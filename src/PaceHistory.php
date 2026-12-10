<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Controllers\Strategy\SheetController;
use RaceWorks\Core\Scope;

/**
 * Earlier run sheets of the same car and track, for driver pace on a sheet
 * where a driver has too few green laps yet (public/js/strategy-model.js
 * historyPace). The browser runs each through the same engine and fit as the
 * sheet itself, so only what the engine reads is sent: the plan's inputs and
 * its laps, plus the brand and model of every tire those sheets (and the
 * Garage's tires in use) could name.
 */
final class PaceHistory {
	/** Sheets sent at most: the newest that have a green lap. */
	public const MAX_SHEETS = 8;

	private const LAP_COLUMNS = 'id, seq, flag, driver_person_id, lap_ms, is_pit, full_tank, fuel_save, excluded, stop_data, driver_carried';

	/**
	 * @return array{sheets: list<array{id: string, name: string, startedAt: int, plan: array, laps: list<array>}>, tireModels: array<string, array{brand: ?string, model: ?string}>}
	 */
	public static function forPlan(Scope $s, array $plan): array {
		$sheets = self::sheets($s, $plan);
		$laps = [];
		if ($sheets) {
			[$in, $params] = self::in(array_column($sheets, 'id'));
			foreach ($s->all(
				'SELECT plan_id, ' . self::LAP_COLUMNS . " FROM strategy_laps
				 WHERE team_id = :team_id AND plan_id IN ({$in}) AND deleted_at IS NULL ORDER BY plan_id, seq",
				$params,
			) as $lap) {
				$planId = $lap['plan_id'];
				unset($lap['plan_id']);
				$lap['stop_data'] = $lap['stop_data'] ? json_decode($lap['stop_data'], true) : null;
				$laps[$planId][] = $lap;
			}
		}
		$out = [];
		foreach ($sheets as $p) {
			$payload = array_intersect_key($p, array_flip(SheetController::PLAN_KEYS));
			$payload['start_tires'] = $p['start_tires'] ? json_decode($p['start_tires'], true) : null;
			$out[] = [
				'id' => $p['id'],
				'name' => $p['name'],
				'startedAt' => (int) strtotime($p['started_at'] . ' UTC') * 1000,
				'plan' => $payload,
				'laps' => $laps[$p['id']] ?? [],
			];
		}
		return ['sheets' => $out, 'tireModels' => self::tireModels($s, array_merge([$plan['id']], array_column($sheets, 'id')))];
	}

	/**
	 * The newest MAX_SHEETS sheets of this sheet's car on its track (and its
	 * layout, when both events name one) that started before it and have a
	 * green lap, newest first. None when the sheet has no car or no track.
	 */
	public static function sheets(Scope $s, array $plan): array {
		$here = $s->one(
			'SELECT en.asset_id, COALESCE(e.track_id, tl.track_id) AS track_id, e.layout_id, COALESCE(sp.race_start_at, sp.created_at) AS started_at
			 FROM strategy_plans sp
			 JOIN events e ON e.id = sp.event_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 LEFT JOIN event_entries en ON en.id = sp.entry_id
			 WHERE sp.team_id = :team_id AND sp.id = :id',
			['id' => $plan['id']],
		);
		if (!$here || !$here['asset_id'] || !$here['track_id']) {
			return [];
		}
		return $s->all(
			"SELECT sp.*, COALESCE(sp.race_start_at, sp.created_at) AS started_at
			 FROM strategy_plans sp
			 JOIN event_entries en ON en.id = sp.entry_id
			 JOIN events e ON e.id = sp.event_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 WHERE sp.team_id = :team_id AND sp.id <> :id AND en.asset_id = :asset
			   AND COALESCE(e.track_id, tl.track_id) = :track
			   AND (e.layout_id IS NULL OR :layout IS NULL OR e.layout_id = :layout)
			   AND COALESCE(sp.race_start_at, sp.created_at) < :started
			   AND EXISTS (SELECT 1 FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL
			               AND l.flag = 'G' AND l.is_pit = 0 AND l.lap_ms > 0)
			 ORDER BY started_at DESC
			 LIMIT " . self::MAX_SHEETS,
			['id' => $plan['id'], 'asset' => $here['asset_id'], 'track' => $here['track_id'], 'layout' => $here['layout_id'], 'started' => $here['started_at']],
		);
	}

	/**
	 * Brand and model of every tire those sheets ran (strategy_tire_laps) and
	 * of every tire in use (a stop on this sheet may fit any of them), for the
	 * tires that have either recorded.
	 *
	 * @param string[] $planIds
	 * @return array<string, array{brand: ?string, model: ?string}>
	 */
	public static function tireModels(Scope $s, array $planIds): array {
		[$in, $params] = self::in($planIds);
		$out = [];
		foreach ($s->all(
			"SELECT p.id, p.brand, p.model FROM parts p JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE p.team_id = :team_id AND pt.category = 'tire' AND (p.brand IS NOT NULL OR p.model IS NOT NULL)
			   AND (p.retired_on IS NULL OR p.id IN (SELECT tl.part_id FROM strategy_tire_laps tl WHERE tl.team_id = :team_id AND tl.plan_id IN ({$in})))",
			$params,
		) as $t) {
			$out[$t['id']] = ['brand' => $t['brand'], 'model' => $t['model']];
		}
		return $out;
	}

	/** @return array{0: string, 1: array<string, string>} placeholders and params for IN (...) */
	private static function in(array $ids): array {
		$params = [];
		foreach (array_values($ids) as $i => $id) {
			$params['i' . $i] = $id;
		}
		return [implode(', ', array_map(fn ($k) => ':' . $k, array_keys($params))), $params];
	}
}
