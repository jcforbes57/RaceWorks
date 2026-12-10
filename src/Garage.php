<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Garage calculations: how far parts have run, where they are, how worn.
 *
 * None of this is stored. Usage comes from installations × track sessions:
 * a session counts toward a part when it ran on the same car while the part
 * was installed:
 *
 *     session.asset_id = installation.asset_id
 *     AND session.starts_at >= installation.installed_at
 *     AND (installation.removed_at IS NULL OR session.starts_at < installation.removed_at)
 *
 * Every method takes a list of part ids and answers for all of them in one
 * query, so a list of 200 tires costs a handful of queries, not 200 each.
 */
final class Garage {
	/** Share of expected life at which a part reads "near" (1.0 and over: "over"). */
	public const LIFE_NEAR = 0.9;

	/** Session s ran on installation i's car while the part was on it. */
	private const IN_WINDOW = 's.asset_id = i.asset_id AND s.team_id = i.team_id AND s.starts_at >= i.installed_at
		AND (i.removed_at IS NULL OR s.starts_at < i.removed_at)';

	/** Session s has a run sheet that logged tires: its tires' and wheels' laps come from the sheet, not the install history. */
	private const SHEET_TIRES = 'EXISTS (SELECT 1 FROM strategy_plans sp WHERE sp.session_id = s.id AND sp.team_id = s.team_id
		AND EXISTS (SELECT 1 FROM strategy_tire_laps tl WHERE tl.plan_id = sp.id))';

	public function __construct(private Scope $scope) {
	}

	/** Where a part is in its expected life: null (no life set), 'ok', 'near' (LIFE_NEAR and over) or 'over' (all of it). */
	public static function lifeState(?float $pct): ?string {
		return match (true) {
			$pct === null => null,
			$pct >= 1 => 'over',
			$pct >= self::LIFE_NEAR => 'near',
			default => 'ok',
		};
	}

	public static function make(): self {
		return new self(scope());
	}

	/** Builds ":p0, :p1, ..." and the matching params for an IN (...) list. */
	private static function in(array $ids, string $prefix = 'p'): array {
		$ids = array_values(array_unique($ids));
		if (!$ids) {
			return ['NULL', []];
		}
		$params = [];
		foreach ($ids as $i => $id) {
			$params[$prefix . $i] = $id;
		}
		return [':' . implode(', :', array_keys($params)), $params];
	}

	/**
	 * Usage since install (excludes initial_km), keyed by part id.
	 *
	 * Normally: every session the part's car ran while the part was on it
	 * (installations × track_sessions). Exception: a session logged from a run
	 * sheet that records tires. For tires, that session's laps come from the
	 * run sheet itself (strategy_tire_laps), because tires can change mid-
	 * session and the run sheet knows which laps each tire did. Discs, pads
	 * and other parts still use the installation history for every session.
	 *
	 * @return array<string, array{km: float, laps: int, sessions: int}>
	 */
	public function usage(array $partIds, ?string $until = null): array {
		[$in, $params] = self::in($partIds);
		$this->odometer = new Odometer($this->scope);   // fresh: data may have changed since the last call
		$out = $this->counts($partIds, $in, $params, $until);
		foreach ($this->odometerKm($partIds, $in, $params, $until) as $id => $km) {
			$out[$id]['km'] = $km;
		}
		return $out;
	}

	private ?Odometer $odometer = null;

	public function odometer(): Odometer {
		return $this->odometer ??= new Odometer($this->scope);
	}

	/**
	 * Distance from the cars' odometers (see Odometer): for each install,
	 * the odometer when it came off (or now, or $until) minus when it went
	 * on. Tires and wheels in run-sheet sessions get their own laps from the
	 * run sheet instead of the whole session, scaled the same way the
	 * odometer scales that session.
	 */
	private function odometerKm(array $partIds, string $in, array $params, ?string $until): array {
		$km = array_fill_keys($partIds, 0.0);
		$installs = $this->scope->all(
			"SELECT i.part_id, i.asset_id, i.installed_at, i.removed_at, pt.category
			 FROM installations i JOIN parts p ON p.id = i.part_id JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE i.team_id = :team_id AND i.part_id IN ({$in})",
			$params,
		);
		$odo = $this->odometer()->load(array_column($installs, 'asset_id'));
		// Sessions whose tire laps the run sheet knows (per asset, with track distance).
		$sheetSessions = [];
		foreach ($this->scope->all(
			"SELECT s.id, s.asset_id, s.starts_at FROM track_sessions s
			 WHERE s.team_id = :team_id AND " . self::SHEET_TIRES
		) as $row) {
			$sheetSessions[$row['asset_id']][] = $row;
		}
		foreach ($installs as $i) {
			$from = $i['installed_at'];
			$to = $i['removed_at'];
			if ($until !== null) {
				if ($from >= $until) {
					continue;
				}
				$to = $to === null || $to > $until ? $until : $to;
			}
			$km[$i['part_id']] += $odo->between($i['asset_id'], $from, $to);
			if (in_array($i['category'], ['tire', 'wheel'], true)) {
				foreach ($sheetSessions[$i['asset_id']] ?? [] as $sess) {
					if ($sess['starts_at'] >= $from && ($to === null || $sess['starts_at'] < $to)) {
						$km[$i['part_id']] -= $odo->sessionKm($i['asset_id'], $sess['id']);
					}
				}
			}
		}
		// Each tire's run-sheet laps, and each wheel's through the tire on it.
		$lapRows = $this->scope->all(
			"SELECT tl.part_id, s.id AS session_id, s.asset_id, s.starts_at, SUM(tl.laps) AS laps, " . session_km_sql('s', 'l') . " AS session_km,
				MAX(s.laps) AS session_laps, COALESCE(MAX(l.length_km), 0) AS length_km
			 FROM strategy_tire_laps tl
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE tl.team_id = :team_id AND tl.part_id IN ({$in})
			 GROUP BY tl.part_id, s.id",
			$params,
		);
		$wheelRows = $this->scope->all(
			"SELECT tm.wheel_part_id AS part_id, s.id AS session_id, s.asset_id, s.starts_at, SUM(tl.laps) AS laps, " . session_km_sql('s', 'l') . " AS session_km,
				MAX(s.laps) AS session_laps, COALESCE(MAX(l.length_km), 0) AS length_km
			 FROM strategy_tire_laps tl
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id
			 JOIN tire_mounts tm ON tm.tire_part_id = tl.part_id AND tm.team_id = tl.team_id
				AND tm.mounted_at <= s.starts_at AND (tm.dismounted_at IS NULL OR tm.dismounted_at > s.starts_at)
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE tl.team_id = :team_id AND tm.wheel_part_id IN ({$in})
			 GROUP BY tm.wheel_part_id, s.id",
			$params,
		);
		$odo->load(array_merge(array_column($lapRows, 'asset_id'), array_column($wheelRows, 'asset_id')));
		foreach (array_merge($lapRows, $wheelRows) as $r) {
			if ($until !== null && $r['starts_at'] >= $until) {
				continue;
			}
			$track = (float) $r['session_km'];
			$scale = $track > 0 ? $odo->sessionKm($r['asset_id'], $r['session_id']) / $track : 1.0;
			$km[$r['part_id']] += (int) $r['laps'] * (float) $r['length_km'] * $scale;
		}
		return array_map(fn ($v) => max(0.0, $v), $km);
	}

	/** Laps and sessions (heat cycles) per part, from sessions while installed and run-sheet tire laps. */
	private function counts(array $partIds, string $in, array $params, ?string $until): array {
		$cut = $until !== null ? ' AND s.starts_at < :until' : '';
		if ($until !== null) {
			$params['until'] = $until;
		}
		$rows = $this->scope->all(
			"SELECT i.part_id,
				COUNT(s.id) AS sessions,
				COALESCE(SUM(s.laps), 0) AS laps,
				COALESCE(SUM(" . session_km_sql('s', 'l') . "), 0) AS km
			 FROM installations i
			 JOIN parts p ON p.id = i.part_id
			 JOIN part_types pt ON pt.id = p.part_type_id
			 JOIN track_sessions s ON " . self::IN_WINDOW . "
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE i.team_id = :team_id AND i.part_id IN ({$in}){$cut}
				AND NOT (pt.category IN ('tire', 'wheel') AND " . self::SHEET_TIRES . ")
			 GROUP BY i.part_id",
			$params,
		);
		// Run-sheet tire laps, for sheets logged as a session. Distance uses the
		// session's layout length, like every other session.
		$sheetRows = $this->scope->all(
			"SELECT tl.part_id,
				COUNT(DISTINCT s.id) AS sessions,
				SUM(tl.laps) AS laps,
				SUM(tl.laps * COALESCE(l.length_km, 0)) AS km
			 FROM strategy_tire_laps tl
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE tl.team_id = :team_id AND tl.part_id IN ({$in}){$cut}
			 GROUP BY tl.part_id",
			$params,
		);
		// A wheel ran whatever the tire mounted on it ran: run-sheet tire laps
		// go to the wheel that tire was on when the session started, so a
		// tire change at a stop moves the laps to the right wheels too.
		$wheelRows = $this->scope->all(
			"SELECT tm.wheel_part_id AS part_id,
				COUNT(DISTINCT s.id) AS sessions,
				SUM(tl.laps) AS laps,
				SUM(tl.laps * COALESCE(l.length_km, 0)) AS km
			 FROM strategy_tire_laps tl
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id
			 JOIN tire_mounts tm ON tm.tire_part_id = tl.part_id AND tm.team_id = tl.team_id
				AND tm.mounted_at <= s.starts_at AND (tm.dismounted_at IS NULL OR tm.dismounted_at > s.starts_at)
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE tl.team_id = :team_id AND tm.wheel_part_id IN ({$in}){$cut}
			 GROUP BY tm.wheel_part_id",
			$params,
		);
		$out = [];
		foreach ($partIds as $id) {
			$out[$id] = ['km' => 0.0, 'laps' => 0, 'sessions' => 0];
		}
		foreach (array_merge($rows, $sheetRows, $wheelRows) as $r) {
			$out[$r['part_id']]['km'] += (float) $r['km'];
			$out[$r['part_id']]['laps'] += (int) $r['laps'];
			$out[$r['part_id']]['sessions'] += (int) $r['sessions'];
		}
		return $out;
	}

	/**
	 * Sessions per installation, counted the way usage() counts a part's:
	 * the car's sessions while the part was on it, except that a tire or
	 * wheel gets a session whose run sheet logged tires only when the sheet
	 * logged it (a wheel: the tire mounted on it). Keyed by installation id.
	 *
	 * @return array<string, int>
	 */
	public function installSessions(array $installIds): array {
		[$in, $params] = self::in($installIds);
		$out = array_fill_keys($installIds, 0);
		$rows = $this->scope->all(
			"SELECT i.id, COUNT(s.id) AS n
			 FROM installations i
			 JOIN parts p ON p.id = i.part_id
			 JOIN part_types pt ON pt.id = p.part_type_id
			 JOIN track_sessions s ON " . self::IN_WINDOW . "
			 WHERE i.team_id = :team_id AND i.id IN ({$in})
				AND NOT (pt.category IN ('tire', 'wheel') AND " . self::SHEET_TIRES . ")
			 GROUP BY i.id
			 UNION ALL
			 SELECT i.id, COUNT(DISTINCT s.id) AS n
			 FROM installations i
			 JOIN strategy_tire_laps tl ON tl.part_id = i.part_id AND tl.team_id = i.team_id
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id AND " . self::IN_WINDOW . "
			 WHERE i.team_id = :team_id AND i.id IN ({$in})
			 GROUP BY i.id
			 UNION ALL
			 SELECT i.id, COUNT(DISTINCT s.id) AS n
			 FROM installations i
			 JOIN tire_mounts tm ON tm.wheel_part_id = i.part_id AND tm.team_id = i.team_id
			 JOIN strategy_tire_laps tl ON tl.part_id = tm.tire_part_id AND tl.team_id = tm.team_id
			 JOIN strategy_plans sp ON sp.id = tl.plan_id
			 JOIN track_sessions s ON s.id = sp.session_id AND " . self::IN_WINDOW . "
				AND tm.mounted_at <= s.starts_at AND (tm.dismounted_at IS NULL OR tm.dismounted_at > s.starts_at)
			 WHERE i.team_id = :team_id AND i.id IN ({$in})
			 GROUP BY i.id",
			$params,
		);
		foreach ($rows as $r) {
			$out[$r['id']] += (int) $r['n'];
		}
		return $out;
	}

	/** Open installations: where each part is right now. */
	public function locations(array $partIds): array {
		[$in, $params] = self::in($partIds);
		$rows = $this->scope->all(
			"SELECT i.id, i.part_id, i.asset_id, i.position, i.installed_at, a.nickname
			 FROM installations i JOIN assets a ON a.id = i.asset_id
			 WHERE i.team_id = :team_id AND i.removed_at IS NULL AND i.part_id IN ({$in})",
			$params,
		);
		return array_column($rows, null, 'part_id');
	}

	/** Current set membership for each part. */
	public function sets(array $partIds): array {
		[$in, $params] = self::in($partIds);
		$rows = $this->scope->all(
			"SELECT m.id AS member_id, m.part_id, m.set_id, m.slot, ps.name
			 FROM part_set_members m JOIN part_sets ps ON ps.id = m.set_id
			 WHERE m.team_id = :team_id AND m.left_at IS NULL AND m.part_id IN ({$in})",
			$params,
		);
		return array_column($rows, null, 'part_id');
	}

	/**
	 * Current tire ↔ wheel pairings for these parts, either side:
	 * [part_id => {mount_id, partner_id, partner_serial, partner_set_id, partner_set, since}].
	 */
	public function mounts(array $partIds): array {
		[$in, $params] = self::in($partIds);
		$rows = $this->scope->all(
			"SELECT tm.id, tm.tire_part_id, tm.wheel_part_id, tm.mounted_at,
				t.serial AS tire_serial, w.serial AS wheel_serial,
				ts.id AS tire_set_id, ts.name AS tire_set, ws.id AS wheel_set_id, ws.name AS wheel_set
			 FROM tire_mounts tm
			 JOIN parts t ON t.id = tm.tire_part_id
			 JOIN parts w ON w.id = tm.wheel_part_id
			 LEFT JOIN part_set_members tsm ON tsm.part_id = t.id AND tsm.left_at IS NULL
			 LEFT JOIN part_sets ts ON ts.id = tsm.set_id
			 LEFT JOIN part_set_members wsm ON wsm.part_id = w.id AND wsm.left_at IS NULL
			 LEFT JOIN part_sets ws ON ws.id = wsm.set_id
			 WHERE tm.team_id = :team_id AND tm.dismounted_at IS NULL
				AND (tm.tire_part_id IN ({$in}) OR tm.wheel_part_id IN ({$in}))",
			$params,
		);
		$out = [];
		foreach ($rows as $r) {
			$out[$r['tire_part_id']] = ['mount_id' => $r['id'], 'partner_id' => $r['wheel_part_id'], 'partner_serial' => $r['wheel_serial'],
				'partner_set_id' => $r['wheel_set_id'], 'partner_set' => $r['wheel_set'], 'since' => $r['mounted_at']];
			$out[$r['wheel_part_id']] = ['mount_id' => $r['id'], 'partner_id' => $r['tire_part_id'], 'partner_serial' => $r['tire_serial'],
				'partner_set_id' => $r['tire_set_id'], 'partner_set' => $r['tire_set'], 'since' => $r['mounted_at']];
		}
		return $out;
	}

	/** Pads and discs come in axle sets: front (FL, FR) or rear (RL, RR). */
	public const AXLE_CATEGORIES = ['brake_disc', 'brake_pad'];

	/**
	 * The corners a set of this type covers: all the type's positions, or for
	 * an axle set only that axle's ("FL,FR" for front).
	 */
	public static function setPositions(array $type, ?string $axle): array {
		$positions = array_values(array_filter(array_map('trim', explode(',', (string) $type['positions']))));
		if (!in_array($type['category'] ?? '', self::AXLE_CATEGORIES, true) || !in_array($axle, ['front', 'rear'], true)) {
			return $positions;
		}
		$prefix = $axle === 'front' ? 'F' : 'R';
		return array_values(array_filter($positions, fn ($p) => str_starts_with(strtoupper($p), $prefix)));
	}

	/** Most recent wear reading for each part. */
	public function latestWear(array $partIds): array {
		[$in, $params] = self::in($partIds);
		// Newest reading per part without window functions (older MySQL has none):
		// join each reading to the part's latest measured_at.
		$rows = $this->scope->all(
			"SELECT w.* FROM wear_readings w
			 JOIN (
				SELECT part_id, MAX(measured_at) AS latest FROM wear_readings
				WHERE team_id = :team_id AND part_id IN ({$in}) GROUP BY part_id
			 ) newest ON newest.part_id = w.part_id AND newest.latest = w.measured_at
			 WHERE w.team_id = :team_id",
			$params,
		);
		return array_column($rows, null, 'part_id');
	}

	/** Lowest of a reading's measurements (the number that decides if it's worn out). */
	public static function minReading(?array $reading): ?float {
		if ($reading === null) {
			return null;
		}
		$values = array_filter([$reading['inside_mm'], $reading['center_mm'], $reading['outside_mm']], fn ($v) => $v !== null);
		return $values ? (float) min($values) : null;
	}

	/**
	 * Parts with everything a list needs: type, total distance, location, set,
	 * latest wear and a status label. $where/$params narrow the parts query.
	 */
	public function parts(string $where = '', array $params = [], string $order = 'pt.sort_order, p.serial'): array {
		$parts = $this->scope->all(
			"SELECT p.*, pt.name AS type_name, pt.category, pt.life_km AS type_life_km, pt.min_wear_mm, pt.positions
			 FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id {$where}
			 ORDER BY {$order}",
			$params,
		);
		return $this->decorate($parts);
	}

	/** Add usage, location, set, wear and status to rows from the parts table. */
	public function decorate(array $parts): array {
		$ids = array_column($parts, 'id');
		if (!$ids) {
			return [];
		}
		$usage = $this->usage($ids);
		$locations = $this->locations($ids);
		$sets = $this->sets($ids);
		$wear = $this->latestWear($ids);
		$mounts = $this->mounts($ids);

		foreach ($parts as &$p) {
			$id = $p['id'];
			$p['usage'] = $usage[$id];
			$p['total_km'] = (float) $p['initial_km'] + $usage[$id]['km'];
			$p['location'] = $locations[$id] ?? null;
			$p['set'] = $sets[$id] ?? null;
			$p['wear'] = $wear[$id] ?? null;
			$p['mount'] = $mounts[$id] ?? null;   // the tire on this wheel, or the wheel under this tire
			$p['wear_min'] = self::minReading($p['wear']);
			$life = $p['life_km'] ?? $p['type_life_km'] ?? null;
			$p['life'] = $life !== null ? (float) $life : null;
			$p['life_pct'] = $p['life'] ? $p['total_km'] / $p['life'] : null;
			$p['life_state'] = self::lifeState($p['life_pct']);
			$p['flags'] = [];
			if ($p['life_state'] === 'over') {
				$p['flags'][] = 'Past expected life';
			} elseif ($p['life_state'] === 'near') {
				$p['flags'][] = 'Near expected life';
			}
			if ($p['wear_min'] !== null && $p['min_wear_mm'] !== null && $p['wear_min'] <= (float) $p['min_wear_mm']) {
				$p['flags'][] = 'Worn to limit';
			}
			$p['status'] = match (true) {
				$p['retired_on'] !== null => 'retired',
				$p['location'] !== null => 'installed',
				default => 'spare',
			};
		}
		return $parts;
	}

	/** Parts currently on a car, grouped by part type then position. */
	public function onAsset(string $assetId): array {
		$parts = $this->parts(
			'AND p.id IN (SELECT part_id FROM installations WHERE team_id = :team_id AND asset_id = :asset AND removed_at IS NULL)',
			['asset' => $assetId],
		);
		$out = [];
		foreach ($parts as $p) {
			$out[$p['part_type_id']][$p['location']['position']] = $p;
		}
		return $out;
	}

	/** Total track distance for cars: base + every session. */
	public function assetDistances(array $assetIds): array {
		[$in, $params] = self::in($assetIds);
		$rows = $this->scope->all(
			"SELECT s.asset_id, COUNT(s.id) AS sessions, COALESCE(SUM(s.laps), 0) AS laps,
				COALESCE(SUM(" . session_km_sql('s', 'l') . "), 0) AS km, MAX(s.starts_at) AS last_run
			 FROM track_sessions s LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE s.team_id = :team_id AND s.asset_id IN ({$in})
			 GROUP BY s.asset_id",
			$params,
		);
		$out = array_column($rows, null, 'asset_id');
		// Distance is the odometer now (readings, with sessions since the last
		// one): km stays "beyond base_km" so base_km + km is the odometer.
		$this->odometer = new Odometer($this->scope);
		$odo = $this->odometer()->load($assetIds);
		foreach ($assetIds as $id) {
			$out[$id] ??= ['asset_id' => $id, 'sessions' => 0, 'laps' => 0, 'km' => 0, 'last_run' => null];
			$base = (float) ($this->scope->value('SELECT base_km FROM assets WHERE team_id = :team_id AND id = :id', ['id' => $id]) ?? 0);
			$out[$id]['odometer_km'] = $odo->at($id);
			$out[$id]['km'] = $out[$id]['odometer_km'] - $base;
			$out[$id]['last_reading'] = $odo->lastReading($id);
		}
		return $out;
	}

	/**
	 * One part onto one corner: close whatever of its type is there, close
	 * its install elsewhere (it can't be on two cars), then open the new
	 * one. False when it's already there.
	 */
	public static function installOne(Scope $s, array $part, array $asset, string $pos, string $at, ?string $note): bool {
		// What's at this position *of this part type*: a tire and a brake pad
		// (or a tire and its wheel) can all be at FL; installing one must not
		// remove the others.
		$here = $s->one(
			'SELECT i.* FROM installations i JOIN parts p ON p.id = i.part_id
			 WHERE i.team_id = :team_id AND i.asset_id = :asset AND i.position = :pos
			 AND i.removed_at IS NULL AND p.part_type_id = :type',
			['asset' => $asset['id'], 'pos' => $pos, 'type' => $part['part_type_id']],
		);
		if ($here !== null && $here['part_id'] === $part['id']) {
			return false; // already there
		}
		if ($here !== null) {
			$s->update('installations', $here['id'], ['removed_at' => $at, 'remove_note' => 'Replaced by ' . $part['serial']]);
		}
		$elsewhere = $s->one('SELECT * FROM installations WHERE team_id = :team_id AND part_id = :part AND removed_at IS NULL', ['part' => $part['id']]);
		if ($elsewhere !== null) {
			$s->update('installations', $elsewhere['id'], ['removed_at' => $at, 'remove_note' => 'Moved to ' . $asset['nickname'] . ' ' . $pos]);
		}
		$s->insert('installations', [
			'part_id' => $part['id'],
			'asset_id' => $asset['id'],
			'position' => $pos,
			'installed_at' => $at,
			'install_note' => $note,
			'created_by' => \RaceWorks\Core\Auth::userId(),
		]);
		return true;
	}

	/**
	 * A part onto a corner with whatever is mounted to it: a tire on a wheel
	 * goes on with its wheel (and the reverse). Returns [part installed,
	 * partner installed]; false where it was already there.
	 *
	 * @return array{0: bool, 1: bool}
	 */
	public static function installWithPartner(Scope $s, array $part, array $asset, string $pos, string $at, ?string $note): array {
		$one = self::installOne($s, $part, $asset, $pos, $at, $note);
		$partnerId = $s->value(
			'SELECT IF(tire_part_id = :id, wheel_part_id, tire_part_id) FROM tire_mounts
			 WHERE team_id = :team_id AND dismounted_at IS NULL AND (tire_part_id = :id OR wheel_part_id = :id)',
			['id' => $part['id']],
		);
		$partner = $partnerId ? $s->find('parts', (string) $partnerId) : null;
		$two = $partner && $partner['retired_on'] === null && self::installOne($s, $partner, $asset, $pos, $at, $note ?? 'With ' . $part['serial']);
		return [$one, $two];
	}
}
