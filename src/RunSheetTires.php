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
}
