<?php
declare(strict_types=1);

namespace RaceWorks;

// The plans resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'strategy_plans',
	'label' => 'run sheet',
	'perm' => 'strategy.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'zone' => $eventZone,
	'fields' => function (?array $row, ?array $parent) {
		$eventId = (string) ($row['event_id'] ?? $parent['id'] ?? '');
		$event = $parent ?? scope()->find('events', $eventId);
		// On a fixed session (practice, qualifying, race) the schedule sets the start and length: shown, not editable.
		$item = !empty($row['schedule_item_id']) ? scope()->find('schedule_items', $row['schedule_item_id']) : null;
		$fixed = ScheduleSessions::isFixed($item);
		$fromSchedule = 'From the schedule: to change it, edit the session on the event\'s Schedule tab, and every run sheet on it follows.';
		return [
			'schedule_item_id' => ['label' => 'Session', 'type' => 'select', 'blank' => 'Not on the schedule', 'options' => ScheduleSessions::options(scope(), $eventId, Lookup::eventZone($event)),
				'help' => 'The session on the schedule this run sheet is for. A practice, qualifying or race session sets the start and length; open track time leaves them to you. Sessions are added on the event\'s Schedule tab.'],
			'mode' => ['label' => 'Mode', 'type' => 'select', 'required' => true,
				'options' => ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'],
				'help' => 'Practice: laps and fuel burn, stops record setup changes and tire readings. Qualifying: fuel left, time left and best lap up front. Race: stints, stop windows and the forecast.'],
			'name' => ['label' => 'Name', 'required' => true, 'max' => 80, 'placeholder' => 'Race 1'],
			'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::entries($parent['id'])],
			'race_start_at' => ['label' => 'Start (green flag)', 'type' => 'datetime', 'help' => $fixed ? $fromSchedule : 'Track local time', 'readonly' => $fixed],
			'race_length_ms' => ['label' => 'Session length', 'type' => 'duration', 'required' => true, 'hours' => true, 'placeholder' => '8:00:00',
				'readonly' => $fixed && isset(ScheduleSessions::timing($item)['race_length_ms']), 'help' => $fixed && isset(ScheduleSessions::timing($item)['race_length_ms']) ? $fromSchedule : null],
			'track_length_km' => ['label' => 'Track length', 'type' => 'distance', 'decimals' => 3],
			'target_lap_ms' => ['label' => 'Target lap time', 'type' => 'duration', 'placeholder' => '1:35.500',
				'help' => 'Blank = the event\'s target lap time (Edit event).'],
			'tank_capacity_l' => ['label' => 'Usable fuel capacity', 'type' => 'fuel',
				'help' => 'Blank = the car\'s (Garage → the car → Edit).'],
			'reserve_l' => ['label' => 'Reserve', 'type' => 'fuel', 'help' => 'Fuel you never plan to use'],
			'start_fuel_l' => ['label' => 'Fuel in car at start', 'type' => 'fuel', 'help' => 'Blank = full tank'],
			'transit_fuel_l' => ['label' => 'Transit + warm-up fuel', 'type' => 'fuel', 'help' => 'Out lap, grid and formation: added to the fuel plan before the laps. Practice / qualifying / sprint.'],
			'intended_laps' => ['label' => 'Intended laps', 'type' => 'int', 'help' => 'Laps you plan to run; the fuel plan works out the fuel for them. Leave blank for the most the session allows (length ÷ regular lap, rounded up).'],
			'fuel_per_lap_l' => ['label' => 'Fuel per green lap', 'type' => 'fuel', 'required' => true, 'decimals' => 3, 'help' => "At a new event this starts from the car's last fuel per distance × this track's length."],
			'fuel_per_lap_caution_l' => ['label' => 'Fuel per yellow lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green'],
			'fuel_per_lap_pace_l' => ['label' => 'Fuel per pace lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as yellow'],
			'fuel_per_lap_save_l' => ['label' => 'Fuel per fuel-save lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green. Drivers can have their own rates (strategy page).'],
			'full_fill_seconds' => ['label' => 'Fuel rig: time to fill an empty tank', 'type' => 'decimal', 'unit' => 'seconds', 'help' => 'The BOP fuel time. Sets the rig\'s refuel rate and the time a stop costs' . (($parent['fueling'] ?? 'rig') === 'jugs' ? '; with jugs it still sets the stop cost.' : '.')],
		] + (($parent['fueling'] ?? 'rig') === 'jugs' ? [
			'jug_fill_l' => ['label' => 'Fuel per jug', 'type' => 'fuel', 'decimals' => 2,
				'help' => 'What a prepared jug holds, for jugs-to-full. Blank = average measured at the latest weighed stop (22 L until then).'],
		] : []) + [
			'required_stops' => ['label' => 'Required pit stops', 'type' => 'int'],
			'min_stop_ms' => ['label' => 'Minimum stop time', 'type' => 'duration', 'placeholder' => '2:30'],
			'pit_lane_ms' => ['label' => 'Pit lane time loss', 'type' => 'duration', 'placeholder' => '0:35'],
			'min_drive_ms' => ['label' => 'Minimum drive time per stint', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:40:00'],
			'max_stint_ms' => ['label' => 'Maximum stint length', 'type' => 'duration', 'hours' => true, 'placeholder' => '1:00:00'],
			'stint_rule_text' => ['label' => 'Stint rule (note)', 'max' => 80, 'placeholder' => '40–60 min'],
			'max_drive_ms' => ['label' => 'Maximum drive time per driver', 'type' => 'duration', 'hours' => true, 'placeholder' => '3:00:00',
				'help' => 'Longest one driver may stay in the car, fuel stops included (WRL: 3:00:00). Blank = no limit.'],
			'drive_warn_ms' => ['label' => 'Drive time: amber from', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:30:00',
				'help' => 'Driver time turns amber this long before the maximum. Blank = 30 min'],
			'fuel_warn_l' => ['label' => 'Fuel left: yellow below', 'type' => 'fuel', 'placeholder' => '20', 'help' => 'Green above this. Blank = 20 L'],
			'fuel_danger_l' => ['label' => 'Fuel left: red from', 'type' => 'fuel', 'placeholder' => '10', 'help' => 'Shades from yellow to red between this and 0. Blank = 10 L'],
			'laps_warn' => ['label' => 'Laps to reserve: yellow below', 'type' => 'decimal', 'placeholder' => '10', 'help' => 'Blank = 10 laps'],
			'laps_danger' => ['label' => 'Laps to reserve: red from', 'type' => 'decimal', 'placeholder' => '5', 'help' => 'Blank = 5 laps'],
			'caution_lap_factor' => ['label' => 'Caution: lap time factor', 'type' => 'decimal', 'placeholder' => '1.4', 'help' => 'For the time-to-stop estimate under caution when this sheet has no yellow laps yet: a yellow lap takes this many times a green lap. Blank = 1.4'],
			'caution_fuel_factor' => ['label' => 'Caution: fuel factor', 'type' => 'decimal', 'placeholder' => '0.5', 'help' => 'A yellow lap uses this share of a green lap\'s fuel (when no yellow rate is set above). Blank = 0.5'],
			'caution_laps' => ['label' => 'Caution: laps assumed to last', 'type' => 'int', 'placeholder' => '3', 'help' => 'The time-to-stop estimate under caution assumes the caution lasts this many more laps, then green. A caution that has run longer is assumed to last 1 more. Blank = 3'],
			'tire_base_tire_c' => ['label' => 'Tires: baseline tire temp', 'type' => 'temp', 'placeholder' => '87',
				'help' => 'The tire temperature the baseline pressures are defined at. The tire pressure panel corrects the start pressure by 0.06 psi per °F away from it.'],
			'tire_base_track_c' => ['label' => 'Tires: base track temp', 'type' => 'temp', 'placeholder' => '87',
				'help' => 'Track temperature the baseline is defined at: 1 psi lower start per 20 °F hotter track.'],
			'cold_min_front_kpa' => ['label' => 'Legal min cold, front', 'type' => 'pressure'],
			'cold_min_rear_kpa' => ['label' => 'Legal min cold, rear', 'type' => 'pressure'],
			'hot_min_kpa' => ['label' => 'Legal min hot', 'type' => 'pressure'],
			'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
		];
	},
	'defaults' => function (?array $parent, $request = null) {
		// Mode from ?mode= (the "New run sheet" links can pass it), else race.
		$mode = $request ? (string) $request->query('mode', '') : '';
		$length = $parent['layout_id']
			? scope()->value('SELECT length_km FROM track_layouts WHERE id = :id AND team_id = :team_id', ['id' => $parent['layout_id']])
			: null;
		$entries = Lookup::entries($parent['id']);
		// Tire method settings carry over from this event's latest run sheet;
		// legal minimums otherwise come from the event's series rules.
		$prev = scope()->one(
			'SELECT tire_base_tire_c, tire_base_track_c, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM strategy_plans
			 WHERE team_id = :team_id AND event_id = :event ORDER BY created_at DESC LIMIT 1',
			['event' => $parent['id']],
		) ?: [];
		$rules = $parent['series_id'] ? scope()->one(
			'SELECT cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM series WHERE team_id = :team_id AND id = :id',
			['id' => $parent['series_id']],
		) : null;
		foreach (['cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa'] as $k) {
			if (($prev[$k] ?? null) === null && ($rules[$k] ?? null) !== null) {
				$prev[$k] = $rules[$k];
			}
		}
		// First run sheet of the event: start fuel per lap from the car's
		// most recent fuel per km elsewhere × this track's length.
		$fuelEstimate = [];
		$hasSheet = scope()->value('SELECT 1 FROM strategy_plans WHERE team_id = :team_id AND event_id = :event LIMIT 1', ['event' => $parent['id']]);
		$entryId = array_key_first($entries);
		if (!$hasSheet && $entryId && $length) {
			$assetId = scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entryId]);
			$history = $assetId ? \RaceWorks\CarHistory::carHistory((string) $assetId) : [];
			unset($history[$parent['id']]);
			$perKm = null;
			foreach ($history as $h) {
				$perKm = $h['fuel_per_km_l'] ?? $perKm;   // in event order: the latest wins
			}
			if ($perKm) {
				$fuelEstimate['fuel_per_lap_l'] = round($perKm * (float) $length, 3);
			}
		}
		// The car's tank and the event's target lap (src/RunSheetDefaults.php).
		$basics = new \RaceWorks\RunSheetDefaults(scope());
		$fromSettings = array_filter([
			'tank_capacity_l' => $basics->tankForForm($entries),
			'target_lap_ms' => $basics->lapForEvent($parent['id']),
		], fn ($v) => $v !== null);
		// From a session's "+ run sheet" on the Schedule tab: that session, that car, its name and time.
		$fromItem = [];
		$itemId = $request ? (string) $request->query('schedule_item_id', '') : '';
		$item = $itemId !== '' ? scope()->one('SELECT * FROM schedule_items WHERE team_id = :team_id AND id = :id AND event_id = :event AND session_kind IS NOT NULL', ['id' => $itemId, 'event' => $parent['id']]) : null;
		if ($item) {
			$fromItem = ['schedule_item_id' => $item['id'], 'name' => preg_replace('/^#\S+\s+/', '', (string) $item['title'])] + ScheduleSessions::timing($item);
			if (!ScheduleSessions::isFixed($item)) {
				unset($fromItem['race_start_at'], $fromItem['race_length_ms']);
			}
		}
		$entryId = $request ? (string) $request->query('entry_id', '') : '';
		return $fromItem + $prev + $fuelEstimate + $fromSettings + [
			'mode' => in_array($mode, ['practice', 'qualifying', 'race'], true) ? $mode : 'race',
			'entry_id' => isset($entries[$entryId]) ? $entryId : array_key_first($entries),
			'track_length_km' => $length,
			'race_length_ms' => 7_200_000,
			'required_stops' => 0,
		];
	},
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		// On a fixed session the schedule is the truth: its start and length, whatever was typed.
		$eventId = (string) ($row['event_id'] ?? $parent['id'] ?? '');
		if (!empty($data['schedule_item_id'])) {
			$item = scope()->one('SELECT * FROM schedule_items WHERE team_id = :team_id AND id = :id AND event_id = :event AND session_kind IS NOT NULL', ['id' => $data['schedule_item_id'], 'event' => $eventId]);
			if (!$item) {
				$errors['schedule_item_id'] = 'Choose a session of this event.';
			} elseif ($item['entry_id'] && ($data['entry_id'] ?? null) && $item['entry_id'] !== $data['entry_id']) {
				$errors['schedule_item_id'] = 'That session is for another car: choose this car\'s session, or one for every car.';
			} elseif (ScheduleSessions::isFixed($item)) {
				$data = ScheduleSessions::timing($item) + $data;
			}
		}
		$data['reserve_l'] ??= 0;
		$data['required_stops'] ??= 0;
		// Blank tank or target lap: the car's and the event's.
		return (new \RaceWorks\RunSheetDefaults(scope()))->fill($data, (string) ($row['event_id'] ?? $parent['id'] ?? ''), $errors);
	},
	'after_save' => function (string $id, array $data, ?array $row): void {
		if ($row !== null) {
			// A person's save: a window saving after it merges against these values (Concurrency).
			scope()->update('strategy_plans', $id, \RaceWorks\Concurrency::stamp($row, \RaceWorks\Concurrency::changedPaths(array_intersect_key($row, $data), $data)), false);
			\RaceWorks\Plans::touch(scope(), $id);
			// Name, mode, start or car changed: its session follows.
			\RaceWorks\RunSheetSession::syncTrackSession(scope(), scope()->find('strategy_plans', $id));
		}
	},
	'trail' => fn (?array $row, ?array $parent) => array_merge($eventTrail('schedule', 'Schedule')($row, $parent), $row ? [[$row['name'], '/strategy/' . $row['id']]] : []),
	'after_delete' => fn (array $row) => '/events/' . $row['event_id'] . '/schedule',
];
