<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Who drives a run sheet lap row nobody has assigned yet. The driver carries
 * forward from the previous row unless that row is a pit stop (a driver change
 * may have happened there), so every path that creates rows and the crew's
 * edits agree on one rule.
 */
final class LapDriver {
	/**
	 * The driver a new row at $seq takes: the nearest earlier row's, or null
	 * when there is none, it has no driver, or it is a pit stop.
	 */
	public static function forNewRow(Scope $s, string $planId, int $seq): ?string {
		$prev = $s->one(
			'SELECT driver_person_id, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq < :seq AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1',
			['p' => $planId, 'seq' => $seq],
		);
		return $prev === null || (int) $prev['is_pit'] === 1 ? null : $prev['driver_person_id'];
	}

	/**
	 * The crew set a row's driver: the rows after it with no driver take it,
	 * through the next pit stop row (inclusive: the stop lap is still the same
	 * driver's) and stopping at the first row that already has a driver.
	 * When the crew changed the row from $was, the rows after it that still
	 * carry $was (copies from before the change) are corrected too: a
	 * correction fixes the run of the same driver. Returns how many rows changed.
	 */
	public static function cascade(Scope $s, string $planId, string $rowId, ?string $was = null): int {
		$row = $s->find('strategy_laps', $rowId);
		if ($row === null || $row['driver_person_id'] === null || $row['deleted_at'] !== null || (int) $row['is_pit'] === 1) {
			return 0;
		}
		$next = $s->all(
			'SELECT id, driver_person_id, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq > :seq AND deleted_at IS NULL ORDER BY seq',
			['p' => $planId, 'seq' => (int) $row['seq']],
		);
		$changed = 0;
		foreach ($next as $n) {
			if ($n['driver_person_id'] !== null && $n['driver_person_id'] !== $was) {
				break;
			}
			$s->update('strategy_laps', $n['id'], ['driver_person_id' => $row['driver_person_id']], false);
			$changed++;
			if ((int) $n['is_pit'] === 1) {
				break;
			}
		}
		return $changed;
	}
}
