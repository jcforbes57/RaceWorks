<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Time;

// The schedule resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'schedule_items',
	'label' => 'schedule item',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'zone' => $eventZone,
	'fields' => fn (?array $row, ?array $parent) => [
		'starts_at' => ['label' => 'Starts', 'type' => 'datetime', 'required' => true, 'help' => 'Track local time'],
		'ends_at' => ['label' => 'Ends', 'type' => 'datetime'],
		'title' => ['label' => 'What', 'required' => true, 'max' => 200, 'placeholder' => 'Mandatory drivers & managers meeting'],
		'session_kind' => ['label' => 'On track', 'type' => 'select', 'blank' => 'No: not a track session', 'options' => ScheduleSessions::KINDS,
			'help' => 'A track session holds a run sheet per car. Practice, qualifying and race sessions set their run sheets\' start and length: change the time here and the sheets follow. Open track time (a test day) leaves each run sheet its own start.'],
		'location' => ['label' => 'Where', 'max' => 120, 'placeholder' => 'Suite 205'],
		'is_internal' => ['label' => 'Internal', 'type' => 'checkbox', 'check_label' => 'Team-internal (not the series schedule)'],
		'is_highlight' => ['label' => 'Highlight', 'type' => 'checkbox', 'check_label' => 'Bold in the event doc'],
		'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => 'All cars', 'options' => $parent ? Lookup::entries($parent['id']) : [],
			'help' => "For a car's own sessions when cars run in different classes or times"],
		'on_clock' => ['label' => 'Pit clock', 'type' => 'checkbox', 'check_label' => 'Count down to this on the pit clock (and to its end, if it has one)'],
		'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
	],
	'defaults' => fn (?array $parent) => ['on_clock' => 0, 'is_internal' => 1, 'starts_at' => Time::toUtc(($parent['start_date'] ?? date('Y-m-d')) . 'T08:00', Lookup::eventZone($parent))],
	'after_save' => function (string $id, array $data, ?array $row): void {
		// The schedule is the truth: a fixed session's run sheets take its start and length.
		$moved = ScheduleSessions::push(scope(), $id);
		if ($moved) {
			flash(plural($moved, 'run sheet') . ' moved to the new time.');
		}
	},
	'trail' => $eventTrail('schedule', 'Schedule'),
	'after_delete' => fn (array $row) => '/events/' . $row['event_id'] . '/schedule',
];
