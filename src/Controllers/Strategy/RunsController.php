<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\RunSheetTires;
use RaceWorks\SheetPresence;

/** A run sheet's runs: the tire and car readings taken between pit stops. */
final class RunsController {
	use PlanAccess;

	/** What each part of a run's record is called, for a conflict (by its first path part, or the whole path). */
	private const RUN_LABELS = ['start.baseline' => 'Baseline pressure', 'start.cold' => 'Cold pressure', 'start.target' => 'Target pressure',
		'start.weather' => 'Weather at the start', 'start.setup' => 'Setup', 'end.hot' => 'Hot reading', 'end.bled' => 'Bled to',
		'end.weather' => 'Weather at the end', 'end.brakes' => 'Brake temperature', 'end.driver' => 'Driver notes', 'end.engineer' => 'Engineer notes'];

	/** Who may save a run's record: anyone who can edit the run sheet or the garage. */
	public static function canSave(): bool {
		return can('strategy.edit') || can('garage.edit');
	}

	/**
	 * Save one run's start / end record (practice). Anyone who can edit the
	 * run sheet or the garage can do this (canSave), so the crew types pressures while
	 * the engineer types laps. base: the record as the page had it. Readings
	 * merge one by one: cold pressures from one person and hot pressures from
	 * another both land; two values for one reading answer 409.
	 */
	public function saveRun(Request $request, string $id): Response {
		if (!self::canSave()) {
			throw new HttpException(403);
		}
		$plan = $this->plan($id);
		$body = $request->json();
		$after = $body['after_lap_id'] ?? null;
		if ($after !== null) {
			$lap = scope()->find('strategy_laps', (string) $after);
			if ($lap === null || $lap['plan_id'] !== $plan['id'] || !$lap['is_pit']) {
				return Response::json(['error' => 'That run does not start after a pit stop on this sheet.'], 400);
			}
		}
		$data = $this->cleanRun(is_array($body['data'] ?? null) ? $body['data'] : []);
		$base = Concurrency::base($body);
		$base = $base === null ? null : $this->cleanRun($base);
		try {
			scope()->transaction(function () use ($plan, $after, $data, $base) {
				// The plan row first, so two first saves of one run make one row.
				scope()->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
				$existing = scope()->one(
					'SELECT * FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan AND ' . ($after === null ? 'after_lap_id IS NULL' : 'after_lap_id = :after') . ' FOR UPDATE',
					['plan' => $plan['id']] + ($after === null ? [] : ['after' => $after]),
				);
				if ($existing && $base !== null) {
					$current = Concurrency::flatten(json_decode((string) $existing['data'], true) ?: []);
					$mine = Concurrency::flatten($data);
					$keys = array_values(array_unique(array_merge(array_keys($current), array_keys($mine), array_keys(Concurrency::flatten($base)))));
					// A reading missing from the base was blank there.
					$was = Concurrency::flatten($base) + array_fill_keys($keys, null);
					$m = Concurrency::merge($current, $was, $mine, $keys);
					if ($m['conflicts']) {
						throw new ConflictException([Concurrency::conflict(['type' => 'run', 'id' => $existing['id'], 'label' => 'Run'], 'edit', $m['conflicts'], self::RUN_LABELS, $existing,
							array_values(array_filter($this->runs($plan['id']), fn ($r) => $r['id'] === $existing['id']))[0] ?? null)]);
					}
					$data = Concurrency::unflatten($m['merged']) + ['start' => [], 'end' => []];
				}
				// (object): an empty start or end is stored as {} not [], so the page
				// can add readings to it.
				$json = json_encode(['start' => (object) $data['start'], 'end' => (object) $data['end']] + $data, JSON_UNESCAPED_UNICODE);
				if ($existing) {
					scope()->update('strategy_runs', $existing['id'], ['data' => $json]);
					$changed = Concurrency::changedPaths(Concurrency::flatten(json_decode((string) $existing['data'], true) ?: []), Concurrency::flatten($data));
					scope()->update('strategy_runs', $existing['id'], Concurrency::stamp($existing, $changed), false);
				} else {
					scope()->insert('strategy_runs', ['plan_id' => $plan['id'], 'after_lap_id' => $after, 'data' => $json] + Concurrency::stamp([], array_keys(Concurrency::flatten($data))));
				}
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		SheetPresence::saved(scope(), $plan['id'], self::clientId($body['client'] ?? null));
		// The pressure method's results, as worked out on the sheet: the next
		// run sheet's baseline and the tire set history read this.
		if (is_array($body['summary'] ?? null)) {
			$summary = json_encode($body['summary'], JSON_UNESCAPED_UNICODE);
			if (strlen($summary) < 20000) {
				scope()->update('strategy_plans', $plan['id'], ['tire_summary' => $summary], false);
			}
		}
		\RaceWorks\Plans::touch(scope(), $plan['id']);
		$revision = \RaceWorks\Plans::revision(scope(), $plan['id']);
		return Response::json(['ok' => true, 'revision' => $revision, 'runs' => $this->runs($plan['id'])]);
	}

	/**
	 * Keep only known fields in range. Readings arrive as kPa and °C.
	 *   start: cold {pos: kpa}, target {pos: kpa}, weather {air_c, track_c, humidity, sky}, setup
	 *   end:   hot {pos: {kpa, in_c, mid_c, out_c}}, brakes {pos: {disc_c, caliper_c}}, driver, engineer
	 */
	private function cleanRun(array $d): array {
		$positions = RunSheetTires::positions(scope());
		$num = fn ($v, float $min, float $max) => is_numeric($v) && (float) $v >= $min && (float) $v <= $max ? round((float) $v, 2) : null;
		$text = fn ($v, int $max) => ($t = trim(mb_substr((string) ($v ?? ''), 0, $max))) === '' ? null : $t;
		$perPos = function ($src, array $ranges) use ($positions, $num) {
			$out = [];
			foreach ((array) $src as $pos => $vals) {
				$pos = strtoupper((string) $pos);
				if (!in_array($pos, $positions, true)) {
					continue;
				}
				if (!is_array($ranges[0] ?? null)) {
					// single value per position
					if (($v = $num($vals, $ranges[0], $ranges[1])) !== null) {
						$out[$pos] = $v;
					}
					continue;
				}
				foreach ($ranges as [$key, $min, $max]) {
					if (is_array($vals) && ($v = $num($vals[$key] ?? null, $min, $max)) !== null) {
						$out[$pos][$key] = $v;
					}
				}
			}
			return $out ?: null;
		};
		$start = $d['start'] ?? [];
		$end = $d['end'] ?? [];
		$weather = array_filter([
			'air_c' => $num($start['weather']['air_c'] ?? null, -40, 70),
			'track_c' => $num($start['weather']['track_c'] ?? null, -40, 90),
			'tire_c' => $num($start['weather']['tire_c'] ?? null, -40, 150),
			'humidity' => $num($start['weather']['humidity'] ?? null, 0, 100),
			'sky' => $text($start['weather']['sky'] ?? null, 40),
		], fn ($v) => $v !== null);
		$endWeather = array_filter([
			'air_c' => $num($end['weather']['air_c'] ?? null, -40, 70),
			'track_c' => $num($end['weather']['track_c'] ?? null, -40, 90),
		], fn ($v) => $v !== null);
		$out = [
			'start' => array_filter([
				'baseline' => $perPos($start['baseline'] ?? [], [0, 1000]),
				'cold' => $perPos($start['cold'] ?? [], [0, 1000]),
				'target' => $perPos($start['target'] ?? [], [0, 1000]),
				'weather' => $weather ?: null,
				'setup' => $text($start['setup'] ?? null, 2000),
			], fn ($v) => $v !== null),
			'end' => array_filter([
				'hot' => $perPos($end['hot'] ?? [], [['kpa', 0, 1000], ['in_c', -50, 300], ['mid_c', -50, 300], ['out_c', -50, 300], ['avg_c', -50, 300]]),
				'bled' => $perPos($end['bled'] ?? [], [0, 1000]),
				'weather' => $endWeather ?: null,
				'brakes' => $perPos($end['brakes'] ?? [], [['disc_c', -50, 1500], ['caliper_c', -50, 600]]),
				'driver' => $text($end['driver'] ?? null, 4000),
				'engineer' => $text($end['engineer'] ?? null, 4000),
			], fn ($v) => $v !== null),
		];
		return $out;
	}
}
