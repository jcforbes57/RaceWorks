<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Fills a plan's blank Used dash cells from bridge readings that arrived too
 * late for the live ingest (bin/dash-backfill.php). A value goes on a row only
 * where the live ingest would have put one: the row exists, is not a pit row,
 * and has no Used dash yet. A filled cell is marked as telemetry's
 * (telemetry_fuel_done), as Telemetry::fuelValues() marks it, so a lap
 * arriving later leaves it alone.
 */
final class DashBackfill {
	/** An estimated reading from samples further from the line than this says too little about the line. */
	public const MAX_GAP_S = 30.0;

	/**
	 * What a backfill does to plan $planId; with $apply, does it. Re-reads each
	 * row inside the transaction, so a cell the crew filled since a dry run is kept.
	 *
	 * @param list<array{seq: int, dash_used_l: float, estimated?: bool, gap_s?: ?float}> $readings
	 * @return list<array{seq: int, value: float, estimated: bool, action: string, reason: ?string, current: ?string}>
	 */
	public static function run(Scope $s, string $planId, array $readings, bool $apply): array {
		if ($s->find('strategy_plans', $planId) === null) {
			throw new \InvalidArgumentException("no strategy plan {$planId} in this team");
		}
		return $s->db()->transaction(function () use ($s, $planId, $readings, $apply) {
			$out = [];
			$filled = 0;
			foreach ($readings as $r) {
				$seq = (int) $r['seq'];
				$value = round((float) $r['dash_used_l'], 2);
				$estimated = !empty($r['estimated']);
				$row = $s->one(
					'SELECT id, is_pit, dash_fuel_used_l FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND seq = :seq AND deleted_at IS NULL FOR UPDATE',
					['plan' => $planId, 'seq' => $seq]);
				$reason = match (true) {
					$row === null => 'no row',
					(int) $row['is_pit'] === 1 => 'pit row',
					$row['dash_fuel_used_l'] !== null => 'has a value',
					!($value >= 0) => 'negative reading',
					$estimated && ($r['gap_s'] ?? null) !== null && (float) $r['gap_s'] > self::MAX_GAP_S => 'estimated from samples more than ' . self::MAX_GAP_S . ' s from the line',
					default => null,
				};
				$out[] = ['seq' => $seq, 'value' => $value, 'estimated' => $estimated, 'action' => $reason === null ? 'fill' : 'skip',
					'reason' => $reason, 'current' => $row['dash_fuel_used_l'] ?? null];
				if ($reason === null && $apply) {
					$s->update('strategy_laps', $row['id'], Telemetry::dashSource(['dash_fuel_used_l' => $value, 'telemetry_fuel_done' => 1], $row, 'telemetry'));
					$filled++;
				}
			}
			if ($filled > 0) {
				$s->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE id = :id AND team_id = :team_id', ['id' => $planId]);
			}
			return $out;
		});
	}
}
