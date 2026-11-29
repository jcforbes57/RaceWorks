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
	 * @return array{positions: string[], sets: list<array{id: string, name: string, tires: array<string, string>}>, tires: list<array{id: string, label: string, set: ?string}>}
	 */
	public static function inventory(Scope $s): array {
		$positions = self::positions($s);
		$tires = $s->all(
			"SELECT p.id, p.serial, p.brand, p.model FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id AND pt.category = 'tire' AND p.retired_on IS NULL
			 ORDER BY p.serial"
		);
		$members = [];
		foreach ($s->all(
			"SELECT m.set_id, m.part_id, m.slot, ps.name FROM part_set_members m
			 JOIN part_sets ps ON ps.id = m.set_id
			 JOIN part_types pt ON pt.id = ps.part_type_id
			 WHERE m.team_id = :team_id AND m.left_at IS NULL AND ps.retired_on IS NULL AND pt.category = 'tire'
			 ORDER BY ps.name, m.slot"
		) as $m) {
			$members[$m['set_id']]['name'] = $m['name'];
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
			$sets[] = ['id' => $setId, 'name' => $info['name'], 'tires' => $byPos];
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
	 * Every practice run with a pressure record on any of these tires, newest
	 * first: which tire was where, cold and hot pressure (kPa), the gain, and
	 * the weather. Runs are worked out from the pit stops the same way the
	 * run sheet does (see runsOf in strategy-engine.js).
	 *
	 * @param string[] $partIds
	 * @return list<array{plan_id: string, plan: string, event: string, when: ?string, run: int, laps: int, tires: array<string, string>, cold: array, hot: array, gain: array<string, float>, air_c: ?float, track_c: ?float, driver: ?string}>
	 */
	public static function pressureHistory(Scope $s, array $partIds): array {
		if (!$partIds) {
			return [];
		}
		$want = array_flip($partIds);
		$params = [];
		foreach (array_values($partIds) as $i => $id) {
			$params['p' . $i] = $id;
		}
		$planIds = $s->column(
			'SELECT DISTINCT plan_id FROM strategy_tire_laps WHERE team_id = :team_id AND part_id IN (:' . implode(', :', array_keys($params)) . ')',
			$params,
		);
		$out = [];
		foreach ($planIds as $planId) {
			$plan = $s->one(
				'SELECT sp.id, sp.name, sp.start_tires, sp.race_start_at, sp.created_at, e.name AS event_name
				 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id WHERE sp.team_id = :team_id AND sp.id = :id',
				['id' => $planId],
			);
			if (!$plan) {
				continue;
			}
			$records = [];
			foreach ($s->all('SELECT after_lap_id, data FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]) as $r) {
				$records[$r['after_lap_id'] ?? ''] = json_decode($r['data'], true) ?: [];
			}
			if (!$records) {
				continue;
			}
			$start = json_decode((string) $plan['start_tires'], true);
			$tires = is_array($start['tires'] ?? null) ? $start['tires'] : [];
			$runs = [];
			$run = null;
			$after = '';
			foreach ($s->all(
				"SELECT id, flag, is_pit, stop_data FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq",
				['plan' => $planId],
			) as $lap) {
				if ($run === null) {
					$run = ['no' => count($runs) + 1, 'after' => $after, 'tires' => $tires, 'laps' => 0];
				}
				if ($lap['flag'] !== 'P') {
					$run['laps']++;
				}
				if ($lap['is_pit']) {
					$runs[] = $run;
					$run = null;
					$after = $lap['id'];
					$stop = json_decode((string) $lap['stop_data'], true);
					if (is_array($stop['tires'] ?? null)) {
						$tires = array_merge($tires, $stop['tires']);
					}
				}
			}
			if ($run !== null) {
				$runs[] = $run;
			}
			foreach ($runs as $run) {
				$rec = $records[$run['after']] ?? null;
				$mine = array_filter($run['tires'], fn ($id) => isset($want[$id]));
				if (!$rec || !$mine) {
					continue;
				}
				$cold = [];
				$hot = [];
				$gain = [];
				foreach ($mine as $pos => $partId) {
					$c = $rec['start']['cold'][$pos] ?? null;
					$h = $rec['end']['hot'][$pos]['kpa'] ?? null;
					$cold[$pos] = $c;
					$hot[$pos] = $rec['end']['hot'][$pos] ?? null;
					if ($c !== null && $h !== null) {
						$gain[$pos] = (float) $h - (float) $c;
					}
				}
				if (!array_filter($cold, fn ($v) => $v !== null) && !array_filter($hot)) {
					continue;
				}
				$out[] = [
					'plan_id' => $planId,
					'plan' => $plan['name'],
					'event' => $plan['event_name'],
					'when' => $plan['race_start_at'] ?? $plan['created_at'],
					'run' => $run['no'],
					'laps' => $run['laps'],
					'tires' => $mine,
					'cold' => $cold,
					'hot' => $hot,
					'gain' => $gain,
					'air_c' => $rec['start']['weather']['air_c'] ?? null,
					'track_c' => $rec['start']['weather']['track_c'] ?? null,
					'driver' => $rec['end']['driver'] ?? null,
				];
			}
		}
		usort($out, fn ($a, $b) => [$b['when'], $b['run']] <=> [$a['when'], $a['run']]);
		return $out;
	}

	/**
	 * Average cold-to-hot gain (kPa) per tire, from its pressure history: the
	 * run sheet's cold-pressure suggestion falls back on this when the sheet
	 * has no earlier run with both readings.
	 *
	 * @return array<string, array{gain: float, runs: int}>
	 */
	public static function gainsByTire(Scope $s, array $partIds): array {
		$sum = [];
		foreach (self::pressureHistory($s, $partIds) as $row) {
			foreach ($row['gain'] as $pos => $g) {
				$id = $row['tires'][$pos];
				$sum[$id]['total'] = ($sum[$id]['total'] ?? 0) + $g;
				$sum[$id]['runs'] = ($sum[$id]['runs'] ?? 0) + 1;
			}
		}
		$out = [];
		foreach ($sum as $id => $x) {
			$out[$id] = ['gain' => round($x['total'] / $x['runs'], 2), 'runs' => $x['runs']];
		}
		return $out;
	}
}
