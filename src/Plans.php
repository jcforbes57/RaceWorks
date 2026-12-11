<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;

/**
 * A run sheet's revision: the number an open sheet polls with. Every write that changes what a sheet shows (its laps,
 * its settings, or the event, series, fuel jugs or driver rates it reads) bumps it, so the next poll gets the new plan.
 * A missed bump leaves open sheets on the old values until something else bumps it.
 */
final class Plans {
	/**
	 * A plan's laps in sheet order, the deleted ones left out. $cols: the columns to read (a SELECT list).
	 *
	 * @return list<array<string, mixed>>
	 */
	public static function laps(Scope $s, string $planId, string $cols = '*'): array {
		return $s->all("SELECT {$cols} FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq", ['plan' => $planId]);
	}

	/** How many race laps a plan has: its laps less the deleted ones and the pace laps. */
	public static function raceLapCount(Scope $s, string $planId): int {
		return (int) $s->value("SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND flag <> 'P'", ['plan' => $planId]);
	}

	/**
	 * One plan changed. $also: other columns of the plan set in the same statement.
	 *
	 * @param array<string, mixed> $also
	 */
	public static function touch(Scope $s, string $planId, array $also = []): void {
		$set = '';
		$params = ['id' => $planId];
		foreach ($also as $col => $value) {
			Db::assertIdentifier($col);
			$set .= ", {$col} = :also_{$col}";
			$params['also_' . $col] = $value;
		}
		$s->execute("UPDATE strategy_plans SET revision = revision + 1{$set} WHERE id = :id AND team_id = :team_id", $params);
	}

	/** Every plan at an event: the event's fueling, fuel density, target lap or driver rates changed. */
	public static function touchEvent(Scope $s, string $eventId): void {
		$s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE team_id = :team_id AND event_id = :event', ['event' => $eventId]);
	}

	/** Every plan at the series' events: its tire minimums changed. */
	public static function touchSeries(Scope $s, string $seriesId): void {
		$s->execute(
			'UPDATE strategy_plans SET revision = revision + 1 WHERE team_id = :team_id AND event_id IN (SELECT id FROM events WHERE team_id = :team_id AND series_id = :series)',
			['series' => $seriesId],
		);
	}

	/** Every plan of the team: something team-wide that sheets read (the fuel jugs) changed. */
	public static function touchTeam(Scope $s): void {
		$s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE team_id = :team_id');
	}

	public static function revision(Scope $s, string $planId): int {
		return (int) $s->value('SELECT revision FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $planId]);
	}
}
