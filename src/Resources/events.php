<?php
declare(strict_types=1);

namespace RaceWorks;

// The events resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'events',
	'label' => 'event',
	'perm' => 'core.edit',
	'fields' => fn (?array $row) => [
		'name' => ['label' => 'Event name', 'required' => true, 'max' => 160, 'placeholder' => 'WRL @ COTA 2026'],
		'series_id' => ['label' => 'Series', 'type' => 'select', 'blank' => '—', 'options' => Lookup::series()],
		'track_id' => ['label' => 'Track', 'type' => 'select', 'blank' => '—', 'options' => Lookup::tracks()],
		'layout_id' => ['label' => 'Layout', 'type' => 'select', 'blank' => 'Track default', 'options' => Lookup::layouts()],
		'target_lap_ms' => ['label' => 'Target lap time', 'type' => 'duration', 'placeholder' => '1:55.000',
			'help' => 'The lap we aim for here. New run sheets start with it; changing it updates this event\'s run sheets still on the old time.'],
		'start_date' => ['label' => 'First day', 'type' => 'date', 'required' => true, 'help' => 'Include travel days'],
		'end_date' => ['label' => 'Last day', 'type' => 'date', 'required' => true],
		'status' => ['label' => 'Status', 'type' => 'select', 'options' => ['planned' => 'Planned', 'confirmed' => 'Confirmed', 'completed' => 'Completed', 'cancelled' => 'Cancelled']],
		'fueling' => ['label' => 'Fueling', 'type' => 'select', 'options' => ['rig' => 'Fuel rig', 'jugs' => 'Fuel jugs'],
			'help' => 'Jugs adds jugs-to-full on the run sheet and jug weighing per stop'],
		'fuel_density_kg_l' => ['label' => 'Fuel density', 'type' => 'density', 'decimals' => 3,
			'help' => 'Blank = team default. Used to turn jug weights into fuel.'],
		'highlights' => ['label' => 'Highlights', 'type' => 'textarea', 'wide' => true, 'help' => 'Opening paragraph of the event doc'],
		'notes' => ['label' => 'Internal notes', 'type' => 'textarea', 'wide' => true],
		'race_monitor_race' => ['label' => 'Race Monitor race', 'max' => 255, 'placeholder' => 'https://www.race-monitor.com/Live/Race/162619',
			'help' => 'Paste the event\'s Race Monitor live timing link (or its number). Run sheets show the field: running order, gaps around our car and where a stop would put us.',
			'after' => '<div class="rm-finder"><button type="button" class="btn" id="rm-find" data-url="' . e(url('/race-monitor/find')) . '">Find</button> <span id="rm-find-msg" class="small muted"></span><div id="rm-find-list"></div></div>'
				. '<script src="' . e(asset('js/rm-finder.js')) . '" defer></script>'],
		'redmist_event' => ['label' => 'Red Mist event', 'max' => 255, 'placeholder' => 'https://redmist.racing/event/540',
			'help' => 'Paste the event\'s Red Mist link (or its number), or pick it with Suggest or Browse (any series on Red Mist). When set, run sheets read live timing from Red Mist first and fall back to Race Monitor.',
			'after' => '<div class="rm-finder"><button type="button" class="btn" id="redmist-find">Suggest</button> <button type="button" class="btn" id="redmist-browse">Browse</button> <select id="redmist-org" aria-label="Red Mist organization"><option value="">Any series</option></select> <span id="redmist-find-msg" class="small muted"></span><div id="redmist-find-list"></div><div id="redmist-find-note" class="small muted"></div></div>'
				. '<script src="' . e(asset('js/rmonitor.js')) . '" defer></script><script src="' . e(asset('js/msgpack.js')) . '" defer></script>'
				. '<script src="' . e(asset('js/redmist.js')) . '" defer></script>'
				. '<script src="' . e(asset('js/redmist-finder.js')) . '" defer></script>'],
	] + self::raceControlTabFields($row),
	'defaults' => fn () => ['status' => 'planned', 'fueling' => 'rig'],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		// Race Monitor: keep the race number from a pasted link.
		if (!empty($data['race_monitor_race'])) {
			if (preg_match('#/Race/(\d+)#i', $data['race_monitor_race'], $m) || preg_match('/^\s*(\d+)\s*$/', $data['race_monitor_race'], $m) || preg_match('/raceid=(\d+)/i', $data['race_monitor_race'], $m)) {
				$data['race_monitor_race'] = $m[1];
			} else {
				$errors['race_monitor_race'] = 'Paste a Race Monitor link like race-monitor.com/Live/Race/162619, or just its number.';
			}
		}
		// Red Mist: keep the event number from a pasted link.
		if (isset($data['redmist_event']) && trim((string) $data['redmist_event']) !== '') {
			$id = self::redmistEventId((string) $data['redmist_event']);
			if ($id === null) {
				$errors['redmist_event'] = 'Paste a Red Mist link like redmist.racing/event/540, or just its number.';
			} else {
				$data['redmist_event'] = $id;
			}
		} elseif (array_key_exists('redmist_event', $data)) {
			$data['redmist_event'] = null;
		}
		if (!empty($data['start_date']) && !empty($data['end_date']) && $data['end_date'] < $data['start_date']) {
			$errors['end_date'] = 'The last day is before the first day.';
		}
		if (!empty($data['layout_id'])) {
			$layoutTrack = scope()->value('SELECT track_id FROM track_layouts WHERE id = :id AND team_id = :team_id', ['id' => $data['layout_id']]);
			if (empty($data['track_id'])) {
				$data['track_id'] = $layoutTrack;
			} elseif ($layoutTrack !== $data['track_id']) {
				$errors['layout_id'] = 'That layout belongs to a different track.';
			}
		} elseif (!empty($data['track_id'])) {
			$data['layout_id'] = scope()->value(
				'SELECT id FROM track_layouts WHERE team_id = :team_id AND track_id = :track ORDER BY is_default DESC, created_at LIMIT 1',
				['track' => $data['track_id']],
			);
		}
		return $data;
	},
	'after_save' => function (string $id, array $data, ?array $row, ?array $parent, array $extra): void {
		\RaceWorks\Controllers\EventsController::ensureDays($id);
		// Run sheets read the event's fueling, fuel density and target lap.
		\RaceWorks\Plans::touchEvent(scope(), $id);
		if ($row !== null && array_key_exists('target_lap_ms', $data)) {
			(new \RaceWorks\RunSheetDefaults(scope()))->eventLapChanged($id,
				$row['target_lap_ms'] === null ? null : (int) $row['target_lap_ms'],
				$data['target_lap_ms'] === null ? null : (int) $data['target_lap_ms']);
		}
		// Race-control tab picked per day (blank = automatic).
		$tabs = [];
		foreach ($extra as $key => $gid) {
			if (str_starts_with($key, 'rc_tab_') && is_string($gid) && preg_match('/^\d+$/', $gid)) {
				$tabs[substr($key, 7, 4) . '-' . substr($key, 11, 2) . '-' . substr($key, 13, 2)] = $gid;
			}
		}
		if (array_filter(array_keys($extra), fn ($k) => str_starts_with($k, 'rc_tab_'))) {
			scope()->update('events', $id, ['race_control_tabs' => $tabs ? json_encode($tabs) : null], false);
		}
	},
	'trail' => fn (?array $row) => array_merge([['Events', '/events']], $row ? [[$row['name'], '/events/' . $row['id']]] : []),
	'after_delete' => fn () => '/events',
];
