<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Time;

// The meals resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'meals',
	'label' => 'meal',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'fields' => fn (?array $row, ?array $parent) => [
		'day_date' => ['label' => 'Day', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
		'slot' => ['label' => 'Meal', 'type' => 'select', 'required' => true, 'options' => ['breakfast' => 'Breakfast', 'lunch' => 'Lunch', 'dinner' => 'Dinner', 'snacks' => 'Snacks']],
		'time_text' => ['label' => 'Time', 'max' => 40, 'placeholder' => '12:00 PM – 1:00 PM'],
		'description' => ['label' => 'What / where', 'max' => 255, 'placeholder' => 'Catered lunch'],
		'location' => ['label' => 'Location', 'max' => 120, 'placeholder' => 'Suite 205'],
		'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
	],
	'defaults' => fn (?array $parent, $request) => ['day_date' => $request->query('day'), 'slot' => $request->query('slot') ?? 'lunch'],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$exists = scope()->value(
			'SELECT id FROM meals WHERE team_id = :team_id AND event_id = :event AND day_date = :day AND slot = :slot',
			['event' => $parent['id'], 'day' => $data['day_date'] ?? '', 'slot' => $data['slot'] ?? ''],
		);
		if ($exists && $exists !== ($row['id'] ?? null)) {
			$errors['slot'] = 'That meal already exists for this day — edit it instead.';
		}
		return $data;
	},
	'trail' => $eventTrail('logistics', 'Logistics'),
];
