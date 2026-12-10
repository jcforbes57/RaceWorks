<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\RunSheetTires;
use RaceWorks\SheetPresence;

/** A run sheet's settings saved from its windows: fueling, driver fuel rates, the fuel plan, the retired lap and the starting tires. */
final class SettingsController {
	use PlanAccess;

	/**
	 * Switch the event's fueling between the rig and jugs from a sheet. The mode belongs to the event (Edit event shows
	 * the same field), so every sheet at the event changes: their revisions move and each picks it up on its next poll.
	 */
	public function setFueling(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$mode = (string) ($request->json()['fueling'] ?? '');
		if (!in_array($mode, ['rig', 'jugs'], true)) {
			return Response::error('Fueling is the rig or jugs.', 422);
		}
		$base = Concurrency::base($request->json());
		try {
			scope()->transaction(function () use ($plan, $base, $mode) {
				$event = Concurrency::lock(scope(), 'events', $plan['event_id']) ?? throw new \RaceWorks\Core\HttpException(404, 'Not found');
				$m = $base !== null && array_key_exists('fueling', $base) ? Concurrency::merge($event, $base, ['fueling' => $mode], ['fueling']) : null;
				if ($m !== null && $m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'event', 'id' => $event['id'], 'label' => 'Fueling'], 'edit',
						$m['conflicts'], ['fueling' => 'Jugs or rig'], null, ['fueling' => $event['fueling']])]);
				}
				scope()->update('events', $plan['event_id'], ['fueling' => $mode]);   // audited with the before and after
				scope()->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE team_id = :team_id AND event_id = :event', ['event' => $plan['event_id']]);
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh)]);
	}

	/**
	 * Save the driver fuel table (strategy page → "Driver fuel rates").
	 * Rates live on the driver's roster entry, so every plan at the event uses them.
	 */
	public function saveDrivers(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$unit = fuel_unit();
		$rates = function (array $values) use ($unit): array {
			$data = [];
			foreach (['green', 'caution', 'save'] as $k) {
				if (!array_key_exists($k, $values)) {
					continue;
				}
				$raw = str_replace(',', '.', trim((string) $values[$k]));
				$data['fuel_' . $k . '_l'] = (is_numeric($raw) && (float) $raw > 0 && (float) $raw < 50)
					? round((float) Units::toLitres((float) $raw, $unit), 3)
					: null;
			}
			return $data;
		};
		$bases = (array) $request->post('rate_base', []);
		$clashed = [];
		foreach ((array) $request->post('rate', []) as $assignmentId => $values) {
			if (!is_array($values)) {
				continue;
			}
			// The rates the page showed (rate_base): someone else's change since is kept, and a clash is not saved.
			$clash = scope()->transaction(function () use ($assignmentId, $values, $bases, $rates, $plan): ?string {
				$assignment = Concurrency::lock(scope(), 'event_assignments', (string) $assignmentId);
				if ($assignment === null || $assignment['event_id'] !== $plan['event_id']) {
					return null;
				}
				$data = $rates($values + ['green' => '', 'caution' => '', 'save' => '']);
				$base = is_array($bases[$assignmentId] ?? null) ? $rates($bases[$assignmentId]) : null;
				if ($base !== null) {
					$m = Concurrency::merge($assignment, $base, $data, array_keys($data));
					if ($m['conflicts']) {
						$who = $assignment['edited_by'] ? db()->value('SELECT name FROM users WHERE id = :id', ['id' => $assignment['edited_by']]) : null;
						$name = scope()->value('SELECT COALESCE(NULLIF(nickname, \'\'), first_name) FROM people WHERE id = :id AND team_id = :team_id', ['id' => $assignment['person_id']]);
						return $name . ($who ? ' (changed by ' . $who . ')' : '');
					}
					$data = array_intersect_key($m['merged'], array_flip($m['changed']));
				}
				if ($data) {
					scope()->update('event_assignments', $assignment['id'], $data + Concurrency::stamp($assignment, Concurrency::changedPaths(array_intersect_key($assignment, $data), $data)));
				}
				return null;
			});
			if ($clash !== null) {
				$clashed[] = $clash;
			}
		}
		\RaceWorks\Plans::touchEvent(scope(), $plan['event_id']);
		if ($clashed) {
			flash('Not saved for ' . implode(', ', $clashed) . ': their rates changed since this page opened. Check them and save again.', 'error');
		} else {
			flash('Driver fuel rates saved. Every plan at this event uses them.');
		}
		return redirect('/strategy/' . $id . '#driver-rates');
	}

	/**
	 * The fuel plan fields typed on the sheet (Fuel plan panel): litres, or
	 * laps for intended_laps. Saves only these, so the panel never touches
	 * the rest of the settings.
	 */
	public function saveFuelPlan(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		$clean = function (array $src) use ($plan): array {
			$data = [];
			foreach (['start_fuel_l' => 500, 'transit_fuel_l' => 100, 'pumpout_l' => 500, 'dash_start_l' => 500, 'dash_end_l' => 500, 'fuel_per_lap_l' => 50] as $key => $max) {
				if (!array_key_exists($key, $src)) {
					continue;
				}
				$v = $src[$key];
				$data[$key] = ($v === null || $v === '') ? null : (is_numeric($v) && (float) $v >= 0 && (float) $v <= $max ? round((float) $v, 3) : ($plan[$key] ?? null));
			}
			if (array_key_exists('intended_laps', $src)) {
				$v = $src['intended_laps'];
				$data['intended_laps'] = is_numeric($v) && (int) $v >= 0 && (int) $v <= 2000 ? (int) $v : null;
			}
			return $data;
		};
		$data = $clean($body);
		if (array_key_exists('fuel_per_lap_l', $data) && $data['fuel_per_lap_l'] === null) {
			unset($data['fuel_per_lap_l']);   // required on the plan
		}
		$base = Concurrency::base($body);
		try {
			$this->savePlanFields($id, $data, $base === null ? null : $clean($base), self::FUEL_PLAN_LABELS);
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		SheetPresence::saved(scope(), $id, self::clientId($body['client'] ?? null));
		$warning = null;
		foreach (['start' => 'odo_start', 'end' => 'odo_end'] as $which => $key) {
			if (array_key_exists($key, $body)) {
				$warning = $this->saveOdometer($plan, $which, $body[$key]) ?? $warning;
			}
		}
		// Always one step, even with nothing changed: the sheet adopts a
		// revision exactly one past its own, so any other change (a telemetry
		// lap) still shows up as a gap it fetches.
		\RaceWorks\Plans::touch(scope(), $id);
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh), 'warning' => $warning]);
	}

	private const FUEL_PLAN_LABELS = ['start_fuel_l' => 'Start fuel', 'transit_fuel_l' => 'Transit fuel', 'pumpout_l' => 'Pumped out',
		'dash_start_l' => 'Dash at start', 'dash_end_l' => 'Dash at end', 'fuel_per_lap_l' => 'Fuel per lap', 'intended_laps' => 'Intended laps'];

	/**
	 * Save some of the plan's fields from a window, merged with what is stored against the values the window
	 * started from ($base; null from a page that sends none: its values are written as they are). Only the
	 * fields this person changed are written; a field someone else changed to another value throws
	 * ConflictException and nothing is written. Returns the fields written.
	 *
	 * @param array<string, mixed> $data
	 * @param array<string, string> $labels
	 */
	private function savePlanFields(string $id, array $data, ?array $base, array $labels): array {
		return scope()->transaction(function () use ($id, $data, $base, $labels): array {
			$stored = Concurrency::lock(scope(), 'strategy_plans', $id);
			$apply = $data;
			if ($base !== null) {
				$m = Concurrency::merge($stored, $base, $data, array_keys($data));
				if ($m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'plan', 'id' => $id, 'label' => (string) $stored['name']], 'edit',
						$m['conflicts'], $labels, $stored, $this->planPayload($stored))]);
				}
				$apply = array_intersect_key($m['merged'], array_flip($m['changed']));
			}
			if ($apply) {
				scope()->update('strategy_plans', $id, $apply);
				scope()->update('strategy_plans', $id, Concurrency::stamp($stored, Concurrency::changedPaths(array_intersect_key($stored, $apply), $apply)), false);
			}
			return $apply;
		});
	}

	/**
	 * "Mark car retired" (the sheet's menu): {lap} marks the car retired on
	 * that race lap, now; {lap: null} puts it back in the race. Race sheets
	 * only; a lap past the last one run is taken as the last one (race laps:
	 * pace rows don't count, as on the sheet). Audited as a plan update;
	 * every sheet picks it up with the next revision.
	 */
	public function saveRetired(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($plan['mode'] ?? 'race') !== 'race') {
			return Response::json(['error' => 'Only a race sheet has a retired car.'], 400);
		}
		$body = $request->json();
		if (!array_key_exists('lap', $body)) {
			return Response::json(['error' => 'Send the lap the car retired on, or null.'], 400);
		}
		$lap = $body['lap'];
		if ($lap !== null && (!is_int($lap) || $lap < 0 || $lap > 5000)) {
			return Response::json(['error' => 'The lap is a whole number from 0 to 5000.'], 400);
		}
		if ($lap !== null) {
			$run = (int) scope()->value("SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL AND COALESCE(flag, 'G') <> 'P'", ['p' => $id]);
			$lap = min($lap, $run);
		}
		$base = Concurrency::base($body);
		try {
			$done = $this->savePlanFields($id, ['retired_lap' => $lap], $base === null || !array_key_exists('retired_lap', $base) ? null : ['retired_lap' => $base['retired_lap']], ['retired_lap' => 'Retired on lap']);
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		if ($done) {
			scope()->update('strategy_plans', $id, ['retired_at' => $lap === null ? null : Time::nowUtc()], false);
		}
		$this->bumpPlan($id);
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh)]);
	}

	/**
	 * Odometer at the start or end of this run sheet's session, typed in the
	 * car's unit: a reading just before the session starts, or at its
	 * planned end. Blank clears it.
	 */
	private function saveOdometer(array $plan, string $which, mixed $value): ?string {
		$asset = $this->planAsset($plan);
		if (!$asset) {
			return 'Choose the car for this run sheet (Settings) to record its odometer.';
		}
		$km = is_numeric($value) && (float) $value >= 0 ? (float) Units::toKm((float) $value, \RaceWorks\Odometer::unit($asset)) : null;
		$sessionStart = $plan['session_id'] ? scope()->value('SELECT starts_at FROM track_sessions WHERE team_id = :team_id AND id = :id', ['id' => $plan['session_id']]) : null;
		$start = strtotime(($sessionStart ?? $plan['race_start_at'] ?? Time::nowUtc()) . ' UTC');
		$at = $which === 'start' ? $start - 1 : $start + max(1, intdiv((int) $plan['race_length_ms'], 1000));
		return \RaceWorks\Odometer::save(scope(), $asset['id'], gmdate('Y-m-d H:i:s', $at), $km, ['plan_id' => $plan['id'], 'which' => $which], 'run_sheet',
			null, $km === null ? null : [(float) $value, \RaceWorks\Odometer::unit($asset)]);
	}

	/** The tires the sheet starts on (Tires panel). */
	public function saveTires(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		$tires = RunSheetTires::clean(scope(), $body['set_id'] ?? null, $body['tires'] ?? null);
		$base = Concurrency::base($body);
		// base.start_tires: the starting tires as the page showed them.
		$base = $base !== null && array_key_exists('start_tires', $base) ? $base : null;
		$shown = is_array($base['start_tires'] ?? null) ? $base['start_tires'] : [];
		$was = $base === null ? null : RunSheetTires::clean(scope(), $shown['set_id'] ?? null, $shown['tires'] ?? null);
		try {
			scope()->transaction(function () use ($id, $tires, $base, $was) {
				$stored = Concurrency::lock(scope(), 'strategy_plans', $id);
				$now = $stored['start_tires'] ? json_decode((string) $stored['start_tires'], true) : null;
				$m = $base === null ? null : Concurrency::merge(['start_tires' => $now], ['start_tires' => $was ?: null], ['start_tires' => $tires ?: null], ['start_tires']);
				if ($m !== null && $m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'plan', 'id' => $id, 'label' => (string) $stored['name']], 'edit',
						$m['conflicts'], ['start_tires' => 'Starting tires'], $stored, $this->planPayload($stored))]);
				}
				if ($m === null || $m['changed']) {
					scope()->update('strategy_plans', $id, ['start_tires' => $tires ? json_encode($tires) : null]);
					scope()->update('strategy_plans', $id, Concurrency::stamp($stored, ['start_tires']), false);
				}
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		\RaceWorks\Plans::touch(scope(), $id);
		RunSheetTires::rebuild(scope(), $id);
		RunSheetTires::syncInstalled(scope(), $id);
		$revision = \RaceWorks\Plans::revision(scope(), $id);
		return Response::json(['ok' => true, 'revision' => $revision, 'plan' => $this->planPayload($this->plan($id))]);
	}
}
