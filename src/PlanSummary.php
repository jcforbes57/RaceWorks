<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * What a run sheet ended up with, as the sheet worked it out (RWStrategy.sheetSummary in
 * public/js/strategy-engine.js, the one owner of these figures): best lap, average green lap and
 * measured fuel for the car's history, and the session per driver for the event debrief.
 * The sheet sends it with its lap saves and whenever the stored one is from an older revision.
 */
final class PlanSummary {
	private const MAX_LAP_MS = 3_600_000;
	private const MAX_DRIVE_MS = 172_800_000;
	private const MAX_LAPS = 100_000;
	private const MAX_DRIVERS = 40;

	/** Store a summary worked out at sheet revision $rev, if the plan is still at it. True when it is the one kept. */
	public static function save(Scope $s, string $planId, mixed $summary, int $rev): bool {
		if (!is_array($summary)) {
			return false;
		}
		$fuel = is_numeric($summary['fuel_per_lap_l'] ?? null) && $summary['fuel_per_lap_l'] > 0 && $summary['fuel_per_lap_l'] < 100
			? round((float) $summary['fuel_per_lap_l'], 4) : null;
		$fuelLaps = self::int($summary['fuel_laps'] ?? null, self::MAX_LAPS);
		$stats = self::stats($summary);
		return $s->execute(
			'UPDATE strategy_plans SET summary_best_ms = :best, summary_avg_green_ms = :avg, summary_fuel_per_lap_l = :fuel, summary_fuel_laps = :laps,
				summary_stats = :stats, summary_rev = :rev
			 WHERE id = :id AND team_id = :team_id AND revision = :rev',
			['id' => $planId, 'rev' => $rev, 'best' => self::int($summary['best_ms'] ?? null, self::MAX_LAP_MS), 'avg' => self::int($summary['avg_green_ms'] ?? null, self::MAX_LAP_MS),
				'fuel' => $fuelLaps ? $fuel : null, 'laps' => $fuel !== null ? $fuelLaps : null, 'stats' => $stats === null ? null : json_encode($stats)],
		) > 0 || (int) $s->value('SELECT summary_rev FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $planId]) === $rev;
	}

	/**
	 * The debrief's figures for a plan row: {overall, drivers, current} with names from $names (person id → name),
	 * or null when no sheet has sent them yet. current: worked out at the sheet's present revision; false when the
	 * sheet changed since (laps filled while nobody had it open).
	 */
	public static function forDebrief(array $plan, array $names): ?array {
		$st = is_string($plan['summary_stats'] ?? null) ? json_decode($plan['summary_stats'], true) : null;
		if (!is_array($st)) {
			return null;
		}
		$name = fn (?string $id) => $id === null ? 'No driver set' : ($names[$id] ?? 'Unknown');
		$overall = array_intersect_key($st, array_flip(['laps', 'best_ms', 'best_lap', 'avg_green_ms', 'drive_ms']));
		$overall['best_driver'] = array_key_exists('best_driver', $st) ? $name($st['best_driver']) : null;
		return [
			'overall' => $overall,
			'drivers' => array_map(fn ($d) => ['name' => $name($d['id'])] + $d, $st['drivers']),
			'current' => $plan['summary_rev'] !== null && (int) $plan['summary_rev'] === (int) $plan['revision'],
		];
	}

	/** The per-driver part of a summary as sent, checked and bounded; null when it has none. */
	private static function stats(array $summary): ?array {
		if (!is_array($summary['drivers'] ?? null) || count($summary['drivers']) > self::MAX_DRIVERS) {
			return null;
		}
		$id = fn ($v) => is_string($v) && preg_match('/^[A-Za-z0-9-]{1,36}$/', $v) ? $v : null;
		$figures = fn (array $x) => [
			'laps' => self::int($x['laps'] ?? null, self::MAX_LAPS) ?? 0,
			'best_ms' => self::int($x['best_ms'] ?? null, self::MAX_LAP_MS),
			'best_lap' => self::int($x['best_lap'] ?? null, self::MAX_LAPS),
			'avg_green_ms' => self::int($x['avg_green_ms'] ?? null, self::MAX_LAP_MS),
			'drive_ms' => self::int($x['drive_ms'] ?? null, self::MAX_DRIVE_MS),
		];
		$drivers = [];
		foreach ($summary['drivers'] as $d) {
			if (is_array($d)) {
				$drivers[] = ['id' => $id($d['id'] ?? null)] + $figures($d);
			}
		}
		return $figures($summary) + ['best_driver' => $id($summary['best_driver'] ?? null), 'drivers' => $drivers];
	}

	private static function int(mixed $v, int $max): ?int {
		return is_numeric($v) && $v > 0 && $v < $max ? (int) round((float) $v) : null;
	}
}
