<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Core\Response;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\FuelJugs;
use RaceWorks\PaceHistory;
use RaceWorks\Telemetry\Status;

/** What every run sheet controller shares: the plan as the browser takes it, the revision bump, and the replies a refused save gets. */
trait PlanAccess {
	private function plan(string $id): array {
		return scope()->findOrFail('strategy_plans', $id);
	}

	/**
	 * Everything the browser's engine needs about the plan: the plan's inputs,
	 * plus the event's fueling mode, each driver's fuel rates and the fuel
	 * measured by jug weighing at each stop.
	 */
	private function planPayload(array $plan, int $loggerAfterMs = 0): array {
		$payload = array_intersect_key($plan, array_flip(PlanKeys::ALL));
		$payload['start_tires'] = $plan['start_tires'] ? json_decode($plan['start_tires'], true) : null;
		$event = scope()->find('events', $plan['event_id']);
		$payload['fueling'] = $event['fueling'] ?? 'rig';
		$payload['density'] = fuel_density($event);
		$payload['data_columns'] = json_decode((string) ($plan['data_columns'] ?? ''), true) ?: [];
		$payload['logger'] = $this->loggerPayload($plan, $loggerAfterMs);
		// Legal tire minimums: the run sheet's own, else the series rules.
		$rules = !empty($event['series_id']) ? scope()->one(
			'SELECT short_name, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa, tire_rules FROM series WHERE team_id = :team_id AND id = :id',
			['id' => $event['series_id']],
		) : null;
		foreach (['cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa'] as $k) {
			if (($payload[$k] ?? null) === null && ($rules[$k] ?? null) !== null) {
				$payload[$k] = $rules[$k];
			}
		}
		$payload['tire_rules'] = $rules['tire_rules'] ?? null;
		$payload['previous_fuel'] = $this->previousFuelRate($plan);
		$payload['prior_pace'] = $this->priorPace($plan);
		$payload['odometer'] = $this->odometerPayload($plan);
		$payload['driver_rates'] = (object) $this->driverRates($plan['event_id']);
		if ($payload['fueling'] === 'jugs') {
			$jugs = FuelJugs::forStrategy(scope(), $plan['id'], fuel_density($event));
			$payload['fuel_stops'] = $jugs['stops'];
			$payload['measured_jug_fill_l'] = $jugs['avg_fill_l'];
		} else {
			$payload['fuel_stops'] = [];
			$payload['measured_jug_fill_l'] = null;
		}
		return $payload;
	}

	/** [person_id => [green_l, caution_l, save_l]] for drivers with their own rates at this event. */
	private function driverRates(string $eventId): array {
		$rates = [];
		foreach (scope()->all(
			'SELECT person_id, fuel_green_l, fuel_caution_l, fuel_save_l FROM event_assignments
			 WHERE team_id = :team_id AND event_id = :event
			 AND (fuel_green_l IS NOT NULL OR fuel_caution_l IS NOT NULL OR fuel_save_l IS NOT NULL)',
			['event' => $eventId],
		) as $r) {
			$rates[$r['person_id']] = ['green_l' => $r['fuel_green_l'], 'caution_l' => $r['fuel_caution_l'], 'save_l' => $r['fuel_save_l']];
		}
		return $rates;
	}

	/**
	 * Logger values for the lap table: only the columns chosen on the Logger
	 * data page (plus a fuel-per-lap channel, for the fuel plan's figure).
	 *
	 * From a CSV import: the chosen session block, keyed by lap number.
	 * Otherwise, live from telemetry: keyed by the telemetry lap each row was
	 * filled from, and only laps after $afterMs (the sheet merges them in).
	 */
	private function loggerPayload(array $plan, int $afterMs = 0): ?array {
		$shown = json_decode((string) ($plan['data_columns'] ?? ''), true) ?: [];
		$row = scope()->one('SELECT columns_json, rows_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		if (!$row) {
			if (!$shown) {
				return null;
			}
			$live = (new Status(scope()))->liveLogger($plan, $shown, $afterMs);
			return ['live' => true, 'columns' => $shown, 'byTelemetry' => (object) $live['laps'], 'since' => $afterMs, 'cursor' => $live['cursor']];
		}
		[$meta, $blocks] = self::loggerImport($row);
		$keep = array_flip(array_merge($shown, preg_grep('/fuel.?lap|fuellap|fuel.?per.?lap/i', $meta['columns']) ?: []));
		$laps = [];
		foreach ($blocks[$meta['block']] ?? [] as $r) {
			if ($r['lap'] !== null && !isset($laps[$r['lap']])) {
				$laps[(string) $r['lap']] = array_intersect_key($r['values'], $keep);
			}
		}
		return ['live' => false, 'columns' => $meta['columns'], 'laps' => (object) $laps];
	}

	/**
	 * A stored CSV import: [meta {columns, block, ...}, session blocks]. A row that is corrupt or empty reads as an
	 * import with no columns and no blocks.
	 */
	private static function loggerImport(array $row): array {
		$meta = json_decode((string) $row['columns_json'], true);
		$blocks = json_decode((string) $row['rows_json'], true);
		$meta = is_array($meta) ? $meta : [];
		$meta['columns'] = is_array($meta['columns'] ?? null) ? array_values(array_filter($meta['columns'], 'is_string')) : [];
		$meta['block'] = (int) ($meta['block'] ?? 0);
		return [$meta, is_array($blocks) ? array_values(array_filter($blocks, 'is_array')) : []];
	}

	/** The car this run sheet is for, or null. */
	private function planAsset(array $plan): ?array {
		$assetId = $plan['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		return $assetId ? scope()->find('assets', (string) $assetId) : null;
	}

	/** Odometer start / end for the fuel plan, in the car's odometer unit. */
	private function odometerPayload(array $plan): ?array {
		$asset = $this->planAsset($plan);
		if (!$asset) {
			return null;
		}
		$unit = \RaceWorks\Odometer::unit($asset);
		$out = ['unit' => $unit, 'start' => null, 'end' => null];
		foreach (scope()->all('SELECT which, odometer_km FROM odometer_readings WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]) as $r) {
			if ($r['which']) {
				$out[$r['which']] = round((float) Units::kmTo((float) $r['odometer_km'], $unit), 1);
			}
		}
		return $out;
	}

	/**
	 * What the previous session for this car actually burned, measured by
	 * pumping out (else by the dash): the next sheet offers it as its L/lap.
	 *
	 * @return array{plan: string, rate: float, how: string}|null
	 */
	private function previousFuelRate(array $plan): ?array {
		if (!$plan['entry_id']) {
			return null;
		}
		foreach (scope()->all(
			'SELECT id, name, start_fuel_l, pumpout_l, dash_start_l, dash_end_l FROM strategy_plans
			 WHERE team_id = :team_id AND entry_id = :entry AND id <> :id
			 AND COALESCE(race_start_at, created_at) <= COALESCE(:start, :created)
			 AND ((start_fuel_l IS NOT NULL AND pumpout_l IS NOT NULL) OR (dash_start_l IS NOT NULL AND dash_end_l IS NOT NULL))
			 ORDER BY COALESCE(race_start_at, created_at) DESC LIMIT 5',
			['entry' => $plan['entry_id'], 'id' => $plan['id'], 'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		) as $p) {
			$laps = (int) scope()->value(
				"SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND flag <> 'P'",
				['plan' => $p['id']],
			);
			if ($laps < 1) {
				continue;
			}
			if ($p['start_fuel_l'] !== null && $p['pumpout_l'] !== null) {
				return ['plan' => $p['name'], 'rate' => round(((float) $p['start_fuel_l'] - (float) $p['pumpout_l']) / $laps, 3), 'how' => 'pump'];
			}
			return ['plan' => $p['name'], 'rate' => round(((float) $p['dash_start_l'] - (float) $p['dash_end_l']) / $laps, 3), 'how' => 'dash'];
		}
		return null;
	}

	/**
	 * This car's pace on its latest earlier race sheet at the same track and layout
	 * (an event naming no layout runs the track's default): the average green lap from the
	 * newest sheet that stored one, with that sheet's best; else, from sheets
	 * that store only a best, the newest best. The run sheet assumes it after
	 * the start until its own first green lap (S.startPace). Race sheets only:
	 * a qualifying or practice average is run light, not at race pace.
	 *
	 * @return array{avg_green_ms: ?int, best_ms: ?int, plan: string, event: string}|null
	 */
	private function priorPace(array $plan): ?array {
		$here = scope()->one(
			'SELECT en.asset_id, COALESCE(e.track_id, tl.track_id) AS track_id, ' . \RaceWorks\TrackMap::EVENT_LAYOUT_SQL . ' AS layout_id
			 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 WHERE sp.team_id = :team_id AND sp.id = :id',
			['id' => $plan['id']],
		);
		if ($here === null || $here['track_id'] === null) {
			return null;
		}
		$bestOnly = null;
		foreach (scope()->all(
			'SELECT sp.name, sp.summary_avg_green_ms, sp.summary_best_ms, e.name AS event
			 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.id <> :id AND sp.mode = :mode
			 AND COALESCE(e.track_id, tl.track_id) = :track AND ' . \RaceWorks\TrackMap::EVENT_LAYOUT_SQL . ' <=> :layout
			 AND COALESCE(sp.race_start_at, sp.created_at) < COALESCE(:start, :created)
			 AND (sp.summary_avg_green_ms IS NOT NULL OR sp.summary_best_ms IS NOT NULL)
			 ORDER BY COALESCE(sp.race_start_at, sp.created_at) DESC LIMIT 20',
			['asset' => $here['asset_id'], 'id' => $plan['id'], 'mode' => 'race', 'track' => $here['track_id'], 'layout' => $here['layout_id'],
				'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		) as $p) {
			$out = ['avg_green_ms' => $p['summary_avg_green_ms'] !== null ? (int) $p['summary_avg_green_ms'] : null,
				'best_ms' => $p['summary_best_ms'] !== null ? (int) $p['summary_best_ms'] : null, 'plan' => $p['name'], 'event' => $p['event']];
			if ($out['avg_green_ms'] !== null) {
				return $out;
			}
			$bestOnly ??= $out;
		}
		return $bestOnly;
	}

	/** What's recorded about each practice run, keyed by the pit lap that started it. */
	private function runs(string $planId): array {
		$out = [];
		foreach (scope()->all('SELECT id, after_lap_id, data, edit_rev FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]) as $r) {
			$data = json_decode($r['data'], true) ?: [];
			// Keep empty start / end as {} on the way out (see saveRun).
			$data['start'] = (object) ($data['start'] ?? []);
			$data['end'] = (object) ($data['end'] ?? []);
			$out[] = ['id' => $r['id'], 'after_lap_id' => $r['after_lap_id'], 'data' => $data, 'edit_rev' => (int) $r['edit_rev']];
		}
		return $out;
	}

	private function bumpPlan(string $id): void {
		\RaceWorks\Plans::touch(scope(), $id);
	}

	/** A browser tab's id (a UUID it keeps in sessionStorage), or null. */
	private static function clientId(mixed $raw): ?string {
		return is_string($raw) && Uuid::valid($raw) ? $raw : null;
	}

	/** A save refused by a merge: 409 with the conflicts (Concurrency::conflict). */
	private static function conflictReply(ConflictException $e): Response {
		return Response::error('Someone else changed this since the page loaded it.', 409, ['code' => 'conflict', 'conflicts' => $e->conflicts]);
	}

	/** The server's clock in ms, so every browser can line up the lap clock. */
	private static function nowMs(): int {
		return (int) round(microtime(true) * 1000);
	}
}
