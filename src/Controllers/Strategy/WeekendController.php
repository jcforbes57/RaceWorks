<?php
declare(strict_types=1);

namespace RaceWorks\Controllers\Strategy;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Lookup;
use RaceWorks\RunSheetDefaults;
use RaceWorks\RunSheetTires;
use RaceWorks\ScheduleSessions;

/** Plan the weekend: one row per session makes the event's run sheets. */
final class WeekendController {
	private const MODES = ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'];

	/**
	 * Plan the weekend: one row per session (P1, P2, Q, R1…) makes all the
	 * run sheets at once, with the car's basics copied from the event's latest
	 * run sheet, and ties each to its session on the event schedule (adding
	 * the session when it isn't there yet). Like the run sheet workbook's
	 * session list on the Data tab.
	 */
	public function weekend(Request $request, string $eventId): Response|string {
		require_can('strategy.edit');
		$event = scope()->findOrFail('events', $eventId);
		$zone = Lookup::eventZone($event);
		$entries = Lookup::entries($eventId);
		$prev = scope()->one('SELECT * FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY created_at DESC LIMIT 1', ['event' => $eventId]);
		$sets = array_column(RunSheetTires::inventory(scope())['sets'], 'name', 'id');
		$errors = [];
		$entryId = $request->str('entry_id') ?: ($prev['entry_id'] ?? array_key_first($entries));
		// Tank from the car, target lap from the event (src/RunSheetDefaults.php);
		// the event's latest run sheet when they aren't set.
		$defaults = new RunSheetDefaults(scope());
		$tankL = $defaults->tankForEntry($entryId) ?? ($prev ? (float) $prev['tank_capacity_l'] : null);
		$lapMs = $defaults->lapForEvent($eventId) ?? ($prev ? (int) $prev['target_lap_ms'] : null);
		$basics = [
			'entry_id' => $entryId,
			'tank' => $request->str('tank') ?: ($tankL !== null ? rtrim(rtrim(number_format((float) Units::litresTo($tankL, fuel_unit()), 2, '.', ''), '0'), '.') : ''),
			'rate' => $request->str('rate') ?: ($prev ? rtrim(rtrim(number_format((float) Units::litresTo((float) $prev['fuel_per_lap_l'], fuel_unit()), 3, '.', ''), '0'), '.') : ''),
			'lap' => $request->str('lap') ?: ($lapMs !== null ? Time::duration($lapMs) : ''),
		];
		$rows = $request->isPost() ? (array) $request->post('s', []) : [];
		if ($request->isPost()) {
			$tank = Units::toLitres(is_numeric($basics['tank']) ? (float) $basics['tank'] : null, fuel_unit());
			$rate = Units::toLitres(is_numeric($basics['rate']) ? (float) $basics['rate'] : null, fuel_unit());
			$lapMs = Time::parseDuration($basics['lap']);
			if (!$tank || !$rate || !$lapMs) {
				$errors['basics'] = 'Fill in the tank, fuel per lap and regular lap time.';
			}
			$sessions = [];
			foreach ($rows as $i => $r) {
				$name = trim(mb_substr((string) ($r['name'] ?? ''), 0, 80));
				if ($name === '') {
					continue;
				}
				$length = Time::parseDuration((string) ($r['length'] ?? ''));
				$date = (string) ($r['date'] ?? '');
				$start = $date !== '' && ($r['start'] ?? '') !== '' ? Time::toUtc($date . 'T' . $r['start'], $zone) : null;
				$pregrid = $date !== '' && ($r['pregrid'] ?? '') !== '' ? Time::toUtc($date . 'T' . $r['pregrid'], $zone) : null;
				if (!$length) {
					$errors['row' . $i] = $name . ': enter the session length (e.g. 0:30:00).';
					continue;
				}
				$sessions[] = ['name' => $name, 'mode' => isset(self::MODES[$r['mode'] ?? '']) ? $r['mode'] : 'practice', 'length' => $length,
					'start' => $start, 'pregrid' => $pregrid, 'set' => isset($sets[$r['set'] ?? '']) ? $r['set'] : null];
			}
			if (!$errors && !$sessions) {
				$errors['basics'] = 'Add at least one session.';
			}
			if (!$errors) {
				$inventory = RunSheetTires::inventory(scope());
				$setTires = array_column($inventory['sets'], 'tires', 'id');
				$entry = $basics['entry_id'] && isset($entries[$basics['entry_id']]) ? $basics['entry_id'] : null;
				$number = $entry ? scope()->value('SELECT race_number FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entry]) : null;
				$copy = $prev ? array_intersect_key($prev, array_flip(['reserve_l', 'fuel_per_lap_caution_l', 'fuel_per_lap_pace_l', 'fuel_per_lap_save_l',
					'full_fill_seconds', 'jug_fill_l', 'min_stop_ms', 'pit_lane_ms', 'min_drive_ms', 'max_stint_ms', 'max_drive_ms', 'drive_warn_ms', 'stint_rule_text', 'track_length_km',
					'fuel_warn_l', 'fuel_danger_l', 'laps_warn', 'laps_danger', 'caution_lap_factor', 'caution_fuel_factor', 'caution_laps', 'tire_base_tire_c', 'tire_base_track_c', 'cold_min_front_kpa',
					'cold_min_rear_kpa', 'hot_min_kpa', 'transit_fuel_l'])) : ['reserve_l' => 0];
				$made = scope()->transaction(function ($s) use ($sessions, $eventId, $entry, $number, $tank, $rate, $lapMs, $copy, $setTires, $zone) {
					$made = 0;
					foreach ($sessions as $x) {
						// The session on the schedule first (one already there for this car or every car, else a
						// new one), so the run sheet is tied to it. No start time: not on the schedule yet.
						$itemId = $x['start'] ? ScheduleSessions::findOrMake($s, [
							'event_id' => $eventId,
							'entry_id' => $entry,
							'starts_at' => $x['start'],
							'ends_at' => gmdate('Y-m-d H:i:s', strtotime($x['start'] . ' UTC') + intdiv($x['length'], 1000)),
							'title' => ($number ? '#' . $number . ' ' : '') . $x['name'],
							'kind' => $x['mode'],
							'notes' => $x['pregrid'] ? 'Pre-grid closes ' . Time::local($x['pregrid'], $zone, 'g:i A') : null,
						]) : null;
						$item = $itemId ? $s->find('schedule_items', $itemId) : null;
						// A session already on the schedule is the truth for its start (and its length, if it has an end).
						$timing = (ScheduleSessions::isFixed($item) ? ScheduleSessions::timing($item) : []) + ['race_start_at' => $x['start'], 'race_length_ms' => $x['length']];
						$s->insert('strategy_plans', $timing + $copy + [
							'event_id' => $eventId,
							'entry_id' => $entry,
							'schedule_item_id' => $itemId,
							'name' => $x['name'],
							'mode' => $x['mode'],
							'pregrid_at' => $x['pregrid'],
							'tank_capacity_l' => $tank,
							'fuel_per_lap_l' => $rate,
							'target_lap_ms' => $lapMs,
							'required_stops' => 0,
							'start_tires' => $x['set'] ? json_encode(['set_id' => $x['set'], 'tires' => $setTires[$x['set']] ?? []]) : null,
						]);
						if ($x['pregrid']) {
							// A deadline on the pit clock.
							$s->insert('schedule_items', [
								'event_id' => $eventId,
								'starts_at' => $x['pregrid'],
								'title' => ($number ? '#' . $number . ' ' : '') . $x['name'] . ' grid closed',
								'entry_id' => $entry,
								'is_internal' => 1,
								'on_clock' => 1,
								'notes' => 'From the run sheet',
							]);
						}
						$made++;
					}
					return $made;
				});
				flash(plural($made, 'run sheet') . ' made' . ($made ? ' and added to the schedule where they have a start time' : '') . '.');
				return redirect('/events/' . $eventId . '/schedule');
			}
		}
		if (!$rows) {
			$dates = array_keys(Lookup::eventDates($event));
			// One blank row; the page adds another as each one is filled in.
			$rows[] = ['name' => '', 'mode' => 'practice', 'date' => $dates[0] ?? '', 'start' => '', 'pregrid' => '', 'length' => '', 'set' => ''];
		}
		return view('strategy/weekend', [
			'title' => 'Plan the weekend · ' . $event['name'],
			'nav' => 'strategy',
			'event' => $event,
			'entries' => $entries,
			'sets' => $sets,
			'dates' => Lookup::eventDates($event),
			'modes' => self::MODES,
			'basics' => $basics,
			'rows' => $rows,
			'errors' => $errors,
			'existing' => scope()->all('SELECT name, mode, race_start_at FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY race_start_at, name', ['event' => $eventId]),
			'zone' => $zone,
		]);
	}
}
