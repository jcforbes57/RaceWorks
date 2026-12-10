<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Time;

// The days resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'event_days',
	'label' => 'day',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'fields' => fn (?array $row, ?array $parent) => [
		'day_date' => ['label' => 'Date', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
		'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Max Track Time, Load-in, Tech & Registration'],
	],
	'trail' => $eventTrail('logistics', 'Logistics'),
];
