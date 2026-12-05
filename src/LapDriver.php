<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Who drives a run sheet lap row nobody has assigned yet. A row holds the
 * data as the car crosses the timing line, so a pit stop row (the long lap
 * that contains the stop) belongs to the driver coming out of it, and the
 * in-lap before it to the driver going in. The driver carries forward from
 * the previous row, except onto a pit stop row, where a driver change may
 * have happened: that row starts blank until the crew names the incoming
 * driver, which then fills down the rows after it up to the next pit row.
 *
 * A driver copied by this class rather than chosen by the crew is flagged
 * (driver_carried): it is dropped when its row becomes a pit stop row, and
 * a later crew edit replaces it. Every path that creates rows and the
 * crew's edits agree on this one rule.
 */
final class LapDriver {
	/**
	 * The driver a new row at $seq takes: the nearest earlier row's (a pit
	 * stop row included), or null when there is none, it has no driver, or
	 * the new row is itself a pit stop row.
	 */
	public static function forNewRow(Scope $s, string $planId, int $seq, bool $isPit = false): ?string {
		if ($isPit) {
			return null;
		}
		$prev = $s->one(
			'SELECT driver_person_id FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq < :seq AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1',
			['p' => $planId, 'seq' => $seq],
		);
		return $prev === null ? null : $prev['driver_person_id'];
	}

	/** Column values for a new row's driver: the carried copy and its flag. */
	public static function newRowValues(Scope $s, string $planId, int $seq, bool $isPit = false): array {
		$d = self::forNewRow($s, $planId, $seq, $isPit);
		return ['driver_person_id' => $d, 'driver_carried' => $d === null ? 0 : 1];
	}

	/**
	 * A row became a pit stop row after it was created: a driver that was only
	 * carried onto it is cleared so the crew is prompted for the incoming one.
	 * A driver the crew chose stays.
	 */
	public static function pitTicked(Scope $s, string $rowId): void {
		$s->execute(
			'UPDATE strategy_laps SET driver_person_id = NULL, driver_carried = 0 WHERE id = :id AND team_id = :team_id AND driver_carried = 1',
			['id' => $rowId],
		);
	}

	/**
	 * A pit stop row stopped being one: with no driver named it takes the
	 * previous row's, as a new row would.
	 */
	public static function pitUnticked(Scope $s, string $rowId): void {
		$row = $s->find('strategy_laps', $rowId);
		if ($row === null || $row['driver_person_id'] !== null || (int) $row['is_pit'] === 1) {
			return;
		}
		$d = self::forNewRow($s, $row['plan_id'], (int) $row['seq']);
		if ($d !== null) {
			$s->update('strategy_laps', $rowId, ['driver_person_id' => $d, 'driver_carried' => 1], false);
		}
	}

	/**
	 * The crew set a row's driver (a pit stop row included: it starts the new
	 * stint): the rows after it take it while they have no driver or only a
	 * carried one, stopping before the next pit stop row and at the first row
	 * whose driver the crew chose.
	 * When the crew changed the row from $was, the rows after it that still
	 * carry $was (copies from before the change) are corrected too: a
	 * correction fixes the run of the same driver. Returns how many rows changed.
	 */
	public static function cascade(Scope $s, string $planId, string $rowId, ?string $was = null): int {
		$row = $s->find('strategy_laps', $rowId);
		if ($row === null || $row['driver_person_id'] === null || $row['deleted_at'] !== null) {
			return 0;
		}
		$next = $s->all(
			'SELECT id, driver_person_id, driver_carried, is_pit FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND seq > :seq AND deleted_at IS NULL ORDER BY seq',
			['p' => $planId, 'seq' => (int) $row['seq']],
		);
		$changed = 0;
		foreach ($next as $n) {
			if ((int) $n['is_pit'] === 1) {
				break;
			}
			if ($n['driver_person_id'] !== null && (int) $n['driver_carried'] !== 1 && $n['driver_person_id'] !== $was) {
				break;
			}
			if ($n['driver_person_id'] !== $row['driver_person_id'] || (int) $n['driver_carried'] !== 1) {
				$s->update('strategy_laps', $n['id'], ['driver_person_id' => $row['driver_person_id'], 'driver_carried' => 1], false);
				$changed++;
			}
		}
		return $changed;
	}
}
