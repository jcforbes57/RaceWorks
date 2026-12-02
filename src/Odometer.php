<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * A car's odometer at any moment, from its readings, with track sessions
 * filling the gaps between them.
 *
 * The odometer is the truth: it counts everything the car did (test drives,
 * dyno runs, the paddock, a car show), which no list of sessions ever will.
 * But readings are only taken now and then, so the sessions say *when* the
 * distance happened:
 *
 *   S(t)          base_km + track distance of every session started before t
 *                 (the old way of counting: laps × layout length)
 *   no readings   odometer(t) = S(t): exactly the old behaviour
 *   between two readings (t0, o0) and (t1, o1)
 *                 the true distance o1 − o0 is shared out in proportion to
 *                 the sessions run: o0 + (o1 − o0) × (S(t) − S(t0)) / (S(t1) − S(t0)),
 *                 or by time when no session ran in between
 *   after the last reading   o_last + (S(t) − S(t_last)): sessions estimate
 *                 until the next reading puts it right
 *   before the first reading o_first − (S(t_first) − S(t))
 *
 * A part's distance is then the odometer when it came off (or now) minus the
 * odometer when it went on, so off-track distance counts toward its life.
 * Everything is in km; each car's odometer unit is only for typing and
 * showing readings.
 */
final class Odometer {
	/** @var array<string, array{base: float, readings: list<array{0: int, 1: float}>, starts: list<int>, cum: list<float>, sessions: array<string, array{0: int, 1: float}>}> */
	private array $cars = [];

	public function __construct(private Scope $scope) {}

	/** Load what's needed for these cars (once each). */
	public function load(array $assetIds): self {
		$need = array_values(array_diff(array_unique(array_filter($assetIds)), array_keys($this->cars)));
		if (!$need) {
			return $this;
		}
		$params = [];
		$names = [];
		foreach ($need as $i => $id) {
			$params['a' . $i] = $id;
			$names[] = ':a' . $i;
			$this->cars[$id] = ['base' => 0.0, 'readings' => [], 'starts' => [], 'cum' => [], 'sessions' => []];
		}
		$in = implode(',', $names);
		foreach ($this->scope->all("SELECT id, base_km FROM assets WHERE team_id = :team_id AND id IN ({$in})", $params) as $a) {
			$this->cars[$a['id']]['base'] = (float) $a['base_km'];
		}
		foreach ($this->scope->all(
			"SELECT asset_id, read_at, odometer_km FROM odometer_readings WHERE team_id = :team_id AND asset_id IN ({$in}) ORDER BY read_at, created_at",
			$params,
		) as $r) {
			$this->cars[$r['asset_id']]['readings'][] = [self::ms($r['read_at']), (float) $r['odometer_km']];
		}
		foreach ($this->scope->all(
			"SELECT s.id, s.asset_id, s.starts_at, " . session_km_sql('s', 'l') . " AS km
			 FROM track_sessions s LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE s.team_id = :team_id AND s.asset_id IN ({$in}) ORDER BY s.starts_at",
			$params,
		) as $s) {
			$c = &$this->cars[$s['asset_id']];
			$t = self::ms($s['starts_at']);
			$c['starts'][] = $t;
			$c['cum'][] = (end($c['cum']) ?: 0.0) + (float) $s['km'];
			$c['sessions'][$s['id']] = [$t, (float) $s['km']];
			unset($c);
		}
		return $this;
	}

	/** Odometer (km) at a moment ("Y-m-d H:i:s" UTC, or null for now). */
	public function at(string $assetId, ?string $when = null): float {
		$this->load([$assetId]);
		return $this->atMs($assetId, $when === null ? self::nowMs() : self::ms($when));
	}

	/** Odometer distance covered between two moments (null end = now). */
	public function between(string $assetId, string $from, ?string $to = null): float {
		return max(0.0, $this->at($assetId, $to) - $this->at($assetId, $from));
	}

	/**
	 * How much odometer distance one track session accounts for: its track
	 * distance scaled by its stretch of readings. Equal to its track distance
	 * when the car has no readings.
	 */
	public function sessionKm(string $assetId, string $sessionId): float {
		$this->load([$assetId]);
		$s = $this->cars[$assetId]['sessions'][$sessionId] ?? null;
		if ($s === null) {
			return 0.0;
		}
		return max(0.0, $this->atMs($assetId, $s[0] + 1) - $this->atMs($assetId, $s[0]));
	}

	/** The latest reading, or null: ['at' => ms, 'km' => float]. */
	public function lastReading(string $assetId): ?array {
		$this->load([$assetId]);
		$r = end($this->cars[$assetId]['readings']);
		return $r ? ['at' => $r[0], 'km' => $r[1]] : null;
	}

	private function atMs(string $assetId, int $t): float {
		$c = $this->cars[$assetId];
		$S = fn (int $x) => $c['base'] + $this->sessionsBefore($c, $x);
		$rs = $c['readings'];
		if (!$rs) {
			return $S($t);
		}
		$first = $rs[0];
		$last = $rs[count($rs) - 1];
		if ($t <= $first[0]) {
			return $first[1] - ($S($first[0]) - $S($t));
		}
		if ($t >= $last[0]) {
			return $last[1] + ($S($t) - $S($last[0]));
		}
		// Between two readings: the latest at or before t and the next one.
		$lo = 0;
		$hi = count($rs) - 1;
		while ($hi - $lo > 1) {
			$mid = intdiv($lo + $hi, 2);
			if ($rs[$mid][0] <= $t) {
				$lo = $mid;
			} else {
				$hi = $mid;
			}
		}
		[$t0, $o0] = $rs[$lo];
		[$t1, $o1] = $rs[$hi];
		$span = $S($t1) - $S($t0);
		$f = $span > 0 ? ($S($t) - $S($t0)) / $span : ($t1 > $t0 ? ($t - $t0) / ($t1 - $t0) : 1.0);
		return $o0 + ($o1 - $o0) * $f;
	}

	/** Track distance of sessions started strictly before $t. */
	private function sessionsBefore(array $c, int $t): float {
		$starts = $c['starts'];
		$lo = 0;
		$hi = count($starts);
		while ($lo < $hi) {
			$mid = intdiv($lo + $hi, 2);
			if ($starts[$mid] < $t) {
				$lo = $mid + 1;
			} else {
				$hi = $mid;
			}
		}
		return $lo > 0 ? $c['cum'][$lo - 1] : 0.0;
	}

	private static function ms(string $utc): int {
		return (int) (strtotime($utc . ' UTC') * 1000);
	}

	private static function nowMs(): int {
		return (int) round(microtime(true) * 1000);
	}

	/** The unit a car's odometer reads in: its own setting, else the team's distance unit. */
	public static function unit(?array $asset): string {
		$u = $asset['odometer_unit'] ?? null;
		return in_array($u, ['km', 'mi'], true) ? $u : distance_unit();
	}

	/**
	 * Save (or clear, with $km null) the reading that belongs to $key, e.g.
	 * ['plan_id' => …, 'which' => 'start'] or ['checklist_item_id' => …], so
	 * editing a value moves its reading instead of adding another. Returns a
	 * warning when the reading doesn't fit the others (lower than an earlier
	 * one or higher than a later one: a typo, or a new dash).
	 */
	public static function save(Scope $s, string $assetId, string $readAt, ?float $km, array $key, string $source, ?string $note = null): ?string {
		$where = [];
		$params = [];
		foreach ($key as $col => $val) {
			if (!in_array($col, ['plan_id', 'session_id', 'checklist_item_id', 'which'], true)) {
				throw new \InvalidArgumentException('Bad odometer key ' . $col);
			}
			$where[] = $col . ' = :k_' . $col;
			$params['k_' . $col] = $val;
		}
		$existing = $s->one('SELECT id FROM odometer_readings WHERE team_id = :team_id AND ' . implode(' AND ', $where), $params);
		if ($km === null) {
			if ($existing) {
				$s->delete('odometer_readings', $existing['id']);
			}
			return null;
		}
		$data = ['asset_id' => $assetId, 'read_at' => $readAt, 'odometer_km' => round($km, 3), 'source' => $source, 'note' => $note] + $key;
		if ($existing) {
			$s->update('odometer_readings', $existing['id'], $data);
			$id = $existing['id'];
		} else {
			$id = $s->insert('odometer_readings', $data + ['created_by' => \RaceWorks\Core\Auth::userId()]);
		}
		return self::check($s, $assetId, $id);
	}

	/** Does this reading fit between its neighbours in time? */
	public static function check(Scope $s, string $assetId, string $readingId): ?string {
		$r = $s->one('SELECT * FROM odometer_readings WHERE team_id = :team_id AND id = :id', ['id' => $readingId]);
		if (!$r) {
			return null;
		}
		$p = ['asset' => $assetId, 'at' => $r['read_at'], 'id' => $readingId];
		$before = $s->value('SELECT MAX(odometer_km) FROM odometer_readings WHERE team_id = :team_id AND asset_id = :asset AND read_at <= :at AND id <> :id', $p);
		$after = $s->value('SELECT MIN(odometer_km) FROM odometer_readings WHERE team_id = :team_id AND asset_id = :asset AND read_at >= :at AND id <> :id', $p);
		if ($before !== null && (float) $r['odometer_km'] < (float) $before) {
			return 'That reading is lower than an earlier one: check the number (or note a new dash).';
		}
		if ($after !== null && (float) $r['odometer_km'] > (float) $after) {
			return 'That reading is higher than a later one: check the number and the time.';
		}
		return null;
	}

	/** For tests: build from plain arrays instead of the database. */
	public static function fromArrays(string $assetId, float $base, array $readings, array $sessions): self {
		$o = new self(scope());
		$c = ['base' => $base, 'readings' => [], 'starts' => [], 'cum' => [], 'sessions' => []];
		foreach ($readings as [$at, $km]) {
			$c['readings'][] = [self::ms($at), (float) $km];
		}
		usort($c['readings'], fn ($a, $b) => $a[0] <=> $b[0]);
		$cum = 0.0;
		foreach ($sessions as $id => [$at, $km]) {
			$t = self::ms($at);
			$cum += $km;
			$c['starts'][] = $t;
			$c['cum'][] = $cum;
			$c['sessions'][$id] = [$t, (float) $km];
		}
		$o->cars[$assetId] = $c;
		return $o;
	}
}
