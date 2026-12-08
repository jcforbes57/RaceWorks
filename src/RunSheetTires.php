<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Tires on a run sheet.
 *
 * The sheet starts on the tires in strategy_plans.start_tires and a pit lap
 * can fit new ones (strategy_laps.stop_data "tires"). Tires fitted at a stop
 * run from the NEXT lap: the in-lap is still on the old ones.
 *
 * From that, rebuild() writes strategy_tire_laps: how many laps each tire
 * ran on this sheet at each position. Garage::usage() counts those laps for
 * tires instead of the installation history, once the sheet is logged as a
 * session, so a mid-session tire change lands on the right tires.
 */
final class RunSheetTires {
	/** Positions on a car, from the first tire part type (FL,FR,RL,RR by default). */
	public static function positions(Scope $s): array {
		$list = (string) ($s->value("SELECT positions FROM part_types WHERE team_id = :team_id AND category = 'tire' ORDER BY sort_order, name LIMIT 1") ?: 'FL,FR,RL,RR');
		$out = array_values(array_filter(array_map('trim', explode(',', strtoupper($list)))));
		return $out ?: ['FL', 'FR', 'RL', 'RR'];
	}

	/**
	 * What the run sheet's tire pickers offer: every tire not retired, and
	 * every tire set not retired with its members by position.
	 *
	 * @return array{positions: string[], sets: list<array{id: string, name: string, brand: string, tires: array<string, string>}>, tires: list<array{id: string, label: string, set: ?string}>}
	 */
	public static function inventory(Scope $s): array {
		$positions = self::positions($s);
		$tires = $s->all(
			"SELECT p.id, p.serial, p.brand, p.model FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id AND pt.category = 'tire' AND p.retired_on IS NULL
			 ORDER BY p.serial"
		);
		$members = [];
		$brandOf = array_column($tires, 'brand', 'id');
		foreach ($s->all(
			"SELECT m.set_id, m.part_id, m.slot, ps.name FROM part_set_members m
			 JOIN part_sets ps ON ps.id = m.set_id
			 JOIN part_types pt ON pt.id = ps.part_type_id
			 WHERE m.team_id = :team_id AND m.left_at IS NULL AND ps.retired_on IS NULL AND pt.category = 'tire'
			 ORDER BY ps.name, m.slot"
		) as $m) {
			$members[$m['set_id']]['name'] = $m['name'];
			$members[$m['set_id']]['brands'][(string) ($brandOf[$m['part_id']] ?? '')] = true;
			$members[$m['set_id']]['rows'][] = $m;
		}
		$setOf = [];
		$sets = [];
		foreach ($members as $setId => $info) {
			// Members with a slot go there; any without one fill the free positions in order.
			$byPos = [];
			$loose = [];
			foreach ($info['rows'] as $m) {
				$slot = strtoupper((string) $m['slot']);
				if ($slot !== '' && in_array($slot, $positions, true) && !isset($byPos[$slot])) {
					$byPos[$slot] = $m['part_id'];
				} else {
					$loose[] = $m['part_id'];
				}
				$setOf[$m['part_id']] = $info['name'];
			}
			foreach ($positions as $pos) {
				if (!isset($byPos[$pos]) && $loose) {
					$byPos[$pos] = array_shift($loose);
				}
			}
			// The set's brand when every tire in it is the same make; blank when they differ or none is recorded.
			$brands = array_keys($info['brands']);
			$sets[] = ['id' => $setId, 'name' => $info['name'], 'brand' => count($brands) === 1 ? $brands[0] : '', 'tires' => $byPos];
		}
		usort($sets, fn ($a, $b) => strnatcasecmp($a['name'], $b['name']));
		return [
			'positions' => $positions,
			'sets' => $sets,
			'tires' => array_map(fn ($t) => [
				'id' => $t['id'],
				'label' => $t['serial'] . (isset($setOf[$t['id']]) ? ' (' . $setOf[$t['id']] . ')' : ''),
				'set' => $setOf[$t['id']] ?? null,
			], $tires),
		];
	}

	/**
	 * Keep only known positions, team tires and a team set id. Returns null
	 * when nothing usable is left.
	 *
	 * @return array{set_id: ?string, tires: array<string, string>}|null
	 */
	public static function clean(Scope $s, mixed $setId, mixed $tires): ?array {
		if (!is_array($tires)) {
			return null;
		}
		$positions = self::positions($s);
		$ids = array_values(array_filter($tires, 'is_string'));
		$known = $ids ? array_flip($s->column(
			"SELECT p.id FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id AND pt.category = 'tire' AND p.id IN (" . implode(',', array_map(fn ($i) => ':p' . $i, array_keys($ids))) . ')',
			array_combine(array_map(fn ($i) => 'p' . $i, array_keys($ids)), $ids),
		)) : [];
		$out = [];
		foreach ($tires as $pos => $partId) {
			$pos = strtoupper((string) $pos);
			if (in_array($pos, $positions, true) && is_string($partId) && isset($known[$partId])) {
				$out[$pos] = $partId;
			}
		}
		if (!$out) {
			return null;
		}
		$set = is_string($setId) && $setId !== ''
			? $s->value('SELECT id FROM part_sets WHERE team_id = :team_id AND id = :id', ['id' => $setId])
			: null;
		return ['set_id' => $set ?: null, 'tires' => $out];
	}

	/** Recount laps per tire for one run sheet. Pace laps count: the tires turned. */
	public static function rebuild(Scope $s, string $planId): void {
		$plan = $s->find('strategy_plans', $planId);
		if ($plan === null) {
			return;
		}
		$start = json_decode((string) ($plan['start_tires'] ?? ''), true);
		$current = is_array($start['tires'] ?? null) ? $start['tires'] : [];
		$count = [];
		foreach ($s->all(
			'SELECT is_pit, stop_data FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
			['plan' => $planId],
		) as $lap) {
			foreach ($current as $pos => $partId) {
				$key = $partId . '|' . $pos;
				$count[$key] = ($count[$key] ?? 0) + 1;
			}
			if ($lap['is_pit']) {
				$stop = json_decode((string) ($lap['stop_data'] ?? ''), true);
				if (is_array($stop['tires'] ?? null)) {
					$current = array_merge($current, $stop['tires']);
				}
			}
		}
		$s->execute('DELETE FROM strategy_tire_laps WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]);
		foreach ($count as $key => $laps) {
			[$partId, $pos] = explode('|', $key, 2);
			$s->execute(
				'INSERT INTO strategy_tire_laps (team_id, plan_id, part_id, position, laps) VALUES (:team_id, :plan, :part, :pos, :laps)',
				['plan' => $planId, 'part' => $partId, 'pos' => $pos, 'laps' => $laps],
			);
		}
	}

	/**
	 * Make the Garage's "installed on car" tires match the run sheet: the
	 * starting tires, then each pit stop's new ones, as of the latest lap.
	 * Each change goes in at its lap's time ("Run sheet Race2, stop on lap
	 * 34"); a tire on a wheel takes its wheel along (Garage::installWithPartner).
	 * Undoing a stop on the sheet puts the earlier tires back the same way.
	 *
	 * Only a sheet that is under way (it has a lap) and is the car's newest
	 * such sheet moves the Garage: editing an old sheet later never rewinds
	 * the car, and a sheet planned ahead (weekend planner) does nothing until
	 * it starts. Returns how many tires (and wheels) were installed.
	 */
	public static function syncInstalled(Scope $s, string $planId): int {
		$plan = $s->find('strategy_plans', $planId);
		$assetId = $plan && $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		$asset = $assetId ? $s->find('assets', (string) $assetId) : null;
		if ($asset === null) {
			return 0;
		}
		$laps = $s->all(
			'SELECT seq, is_pit, stop_data, entered_ms FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
			['plan' => $planId],
		);
		if (!$laps || self::newerSheetFor($s, $plan, (string) $assetId)) {
			return 0;
		}
		// Each corner's timeline: the starting tire, then each stop's (lap and time).
		$prefix = 'Run sheet ' . $plan['name'] . ', ';
		$start = json_decode((string) ($plan['start_tires'] ?? ''), true);
		$startAt = $plan['race_start_at'] ?: ($laps[0]['entered_ms'] ? gmdate('Y-m-d H:i:s', intdiv((int) $laps[0]['entered_ms'], 1000)) : gmdate('Y-m-d H:i:s'));
		$timeline = [];
		foreach ((is_array($start['tires'] ?? null) ? $start['tires'] : []) as $pos => $partId) {
			$timeline[(string) $pos][] = ['part' => $partId, 'at' => $startAt, 'note' => $prefix . 'starting tires'];
		}
		foreach ($laps as $i => $lap) {
			$stop = $lap['is_pit'] ? json_decode((string) ($lap['stop_data'] ?? ''), true) : null;
			if (!is_array($stop['tires'] ?? null)) {
				continue;
			}
			$at = $lap['entered_ms'] ? gmdate('Y-m-d H:i:s', intdiv((int) $lap['entered_ms'], 1000)) : gmdate('Y-m-d H:i:s');
			foreach ($stop['tires'] as $pos => $partId) {
				$timeline[(string) $pos][] = ['part' => $partId, 'at' => $at, 'note' => $prefix . 'stop on lap ' . ($i + 1)];
			}
		}
		return (int) $s->transaction(function (Scope $s) use ($timeline, $asset, $prefix) {
			$installed = 0;
			foreach ($timeline as $pos => $steps) {
				$pos = (string) $pos;
				$steps = array_values(array_filter($steps, fn ($t) => is_string($t['part'])));
				self::undoDropped($s, $asset, $pos, $steps, $prefix);
				// Steps already in the Garage (found by part and note) are done;
				// apply only the ones after the last of those, in order.
				$from = 0;
				foreach ($steps as $k => $t) {
					$done = $s->value(
						'SELECT 1 FROM installations WHERE team_id = :team_id AND asset_id = :asset AND position = :pos AND part_id = :part AND install_note = :note LIMIT 1',
						['asset' => $asset['id'], 'pos' => $pos, 'part' => $t['part'], 'note' => mb_substr($t['note'], 0, 255)],
					);
					$from = $done ? $k + 1 : $from;
				}
				foreach (array_slice($steps, $from) as $t) {
					$part = $s->find('parts', $t['part']);
					if ($part === null || $part['retired_on'] !== null) {
						continue;
					}
					// Never install before what's on the car now (a Garage change made
					// after the stop's lap time): keep the history in order.
					$here = $s->value(
						'SELECT MAX(i.installed_at) FROM installations i JOIN parts p ON p.id = i.part_id
						 WHERE i.team_id = :team_id AND i.asset_id = :asset AND i.position = :pos AND i.removed_at IS NULL AND p.part_type_id = :type',
						['asset' => $asset['id'], 'pos' => $pos, 'type' => $part['part_type_id']],
					);
					$at = $here !== null && (string) $here > $t['at'] ? (string) $here : $t['at'];
					[$one, $partner] = Garage::installWithPartner($s, $part, $asset, $pos, $at, mb_substr($t['note'], 0, 255));
					$installed += ($one ? 1 : 0) + ($partner ? 1 : 0);
				}
			}
			return $installed;
		});
	}

	/**
	 * A stop taken off the sheet (or the starting tires changed): while the
	 * tire on at $pos was put there by this sheet for a step that's no longer
	 * on its timeline, delete that install (and its wheel's) and reopen what it
	 * replaced, so the history reads as if that change never happened rather
	 * than as two extra changes.
	 */
	private static function undoDropped(Scope $s, array $asset, string $pos, array $steps, string $prefix): void {
		$keep = array_map(fn ($t) => $t['part'] . '|' . mb_substr($t['note'], 0, 255), $steps);
		for ($guard = 0; $guard < 50; $guard++) {
			$here = $s->one(
				"SELECT i.* FROM installations i JOIN parts p ON p.id = i.part_id JOIN part_types t ON t.id = p.part_type_id
				 WHERE i.team_id = :team_id AND i.asset_id = :asset AND i.position = :pos AND i.removed_at IS NULL AND t.category = 'tire'",
				['asset' => $asset['id'], 'pos' => $pos],
			);
			if ($here === null || !str_starts_with((string) $here['install_note'], $prefix) || in_array($here['part_id'] . '|' . $here['install_note'], $keep, true)) {
				return;
			}
			$when = ['asset' => $asset['id'], 'pos' => $pos, 'at' => $here['installed_at'], 'note' => $here['install_note']];
			foreach ($s->column('SELECT id FROM installations WHERE team_id = :team_id AND asset_id = :asset AND position = :pos AND installed_at = :at AND install_note = :note', $when) as $id) {
				$s->delete('installations', (string) $id);
			}
			$reopen = $s->column(
				"SELECT id FROM installations WHERE team_id = :team_id AND removed_at = :at
				 AND ((asset_id = :asset AND position = :pos AND remove_note LIKE 'Replaced by %') OR remove_note = :moved)",
				['asset' => $asset['id'], 'pos' => $pos, 'at' => $here['installed_at'], 'moved' => 'Moved to ' . $asset['nickname'] . ' ' . $pos],
			);
			foreach ($reopen as $id) {
				$s->update('installations', (string) $id, ['removed_at' => null, 'remove_note' => null]);
			}
		}
	}

	/** Whether the car has a later run sheet under way than $plan (one with a lap). */
	private static function newerSheetFor(Scope $s, array $plan, string $assetId): bool {
		return (bool) $s->value(
			'SELECT 1 FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.id <> :id
			 AND COALESCE(sp.race_start_at, sp.created_at) > COALESCE(:start, :created)
			 AND EXISTS (SELECT 1 FROM strategy_laps l WHERE l.team_id = sp.team_id AND l.plan_id = sp.id AND l.deleted_at IS NULL)
			 LIMIT 1',
			['asset' => $assetId, 'id' => $plan['id'], 'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		);
	}

	/**
	 * The previous session's suggested baseline for this car: the newest other
	 * run sheet for the same car (entry) with pressure results, started (or
	 * made) no later than this one.
	 *
	 * @return array{plan_id: string, plan: string, baseline: array<string, float>, target: array<string, float>}|null
	 */
	public static function previousBaseline(Scope $s, array $plan): ?array {
		if (!$plan['entry_id']) {
			return null;
		}
		$row = $s->one(
			'SELECT id, name, tire_summary FROM strategy_plans
			 WHERE team_id = :team_id AND entry_id = :entry AND id <> :id AND tire_summary IS NOT NULL
			 AND COALESCE(race_start_at, created_at) <= COALESCE(:start, :created)
			 ORDER BY COALESCE(race_start_at, created_at) DESC LIMIT 1',
			['entry' => $plan['entry_id'], 'id' => $plan['id'], 'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		);
		$sum = $row ? json_decode((string) $row['tire_summary'], true) : null;
		if (!is_array($sum['corners'] ?? null)) {
			return null;
		}
		$baseline = [];
		$target = [];
		foreach ($sum['corners'] as $pos => $c) {
			if (isset($c['suggested'])) {
				$baseline[$pos] = (float) $c['suggested'];
			}
			if (isset($c['target'])) {
				$target[$pos] = (float) $c['target'];
			}
		}
		return $baseline ? ['plan_id' => $row['id'], 'plan' => $row['name'], 'baseline' => $baseline, 'target' => $target] : null;
	}

	/**
	 * Pressure history for some tires, newest first: every run sheet whose
	 * saved pressure results include any of them, per position: baseline,
	 * actual start, hot equivalent, growth, total bleed and suggested baseline
	 * (kPa), with the conditions.
	 *
	 * @param string[] $partIds
	 */
	public static function pressureHistory(Scope $s, array $partIds): array {
		if (!$partIds) {
			return [];
		}
		$want = array_flip($partIds);
		$out = [];
		foreach ($s->all(
			'SELECT sp.id, sp.name, sp.mode, sp.tire_summary, COALESCE(sp.race_start_at, sp.created_at) AS at, e.name AS event_name
			 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id
			 WHERE sp.team_id = :team_id AND sp.tire_summary IS NOT NULL ORDER BY at DESC'
		) as $p) {
			$sum = json_decode((string) $p['tire_summary'], true);
			$tires = is_array($sum['tires'] ?? null) ? $sum['tires'] : [];
			$mine = array_filter($tires, fn ($id) => is_string($id) && isset($want[$id]));
			if (!$mine) {
				continue;
			}
			$out[] = [
				'plan_id' => $p['id'],
				'plan' => $p['name'],
				'mode' => $p['mode'],
				'event' => $p['event_name'],
				'when' => $p['at'],
				'tires' => $mine,
				'corners' => $sum['corners'] ?? [],
				'conditions' => $sum['conditions'] ?? [],
			];
		}
		return $out;
	}
}
