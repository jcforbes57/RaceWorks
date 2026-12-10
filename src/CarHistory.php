<?php
declare(strict_types=1);

namespace RaceWorks;

/** A car's figures from its run sheets, event by event. */
final class CarHistory {
	/**
	 * Per event, for a car: best lap over all its run sheets, and the fuel per
	 * lap from its final session (the last one by start time with a measured
	 * figure; usually the last race), turned into fuel per km so it carries
	 * over to tracks of a different length.
	 *
	 * Fuel per lap comes from the sheet's Stats (full-to-full stops and dash
	 * readings); a sheet without those falls back to its fuel plan's pump-out
	 * (installed − pumped out, over its green laps).
	 *
	 * @return array<string, array{best_ms: ?int, fuel_per_lap_l: ?float, fuel_per_km_l: ?float, from: ?string}> keyed by event id
	 */
	public static function carHistory(string $assetId, ?string $eventId = null): array {
		$out = [];
		foreach (scope()->all(
			"SELECT sp.id, sp.event_id, sp.name, sp.track_length_km, sp.summary_best_ms, sp.summary_fuel_per_lap_l, sp.start_fuel_l, sp.pumpout_l,
				(SELECT COUNT(*) FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL AND l.flag <> 'P') AS green_laps
			 FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset" . ($eventId ? ' AND sp.event_id = :event' : '') . "
			 ORDER BY COALESCE(sp.race_start_at, sp.created_at)",
			['asset' => $assetId] + ($eventId ? ['event' => $eventId] : []),
		) as $p) {
			$e = &$out[$p['event_id']];
			$e ??= ['best_ms' => null, 'fuel_per_lap_l' => null, 'fuel_per_km_l' => null, 'from' => null];
			if ($p['summary_best_ms'] !== null && ($e['best_ms'] === null || (int) $p['summary_best_ms'] < $e['best_ms'])) {
				$e['best_ms'] = (int) $p['summary_best_ms'];
			}
			$rate = $p['summary_fuel_per_lap_l'] !== null ? (float) $p['summary_fuel_per_lap_l'] : null;
			if ($rate === null && $p['start_fuel_l'] !== null && $p['pumpout_l'] !== null && $p['green_laps'] > 0) {
				$rate = ((float) $p['start_fuel_l'] - (float) $p['pumpout_l']) / (int) $p['green_laps'];
			}
			if ($rate !== null && $rate > 0) {
				// Ordered by start, so the last one wins: the final session.
				$e['fuel_per_lap_l'] = $rate;
				$e['fuel_per_km_l'] = (float) $p['track_length_km'] > 0 ? $rate / (float) $p['track_length_km'] : null;
				$e['from'] = $p['name'];
			}
			unset($e);
		}
		return $out;
	}
}
