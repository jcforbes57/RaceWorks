<?php
declare(strict_types=1);

namespace RaceWorks;

// The travel resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'travel_legs',
	'label' => 'travel leg',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'zone' => $eventZone,
	'fields' => fn () => [
		'mode' => ['label' => 'How', 'type' => 'select', 'options' => ['tow' => 'Truck & trailer', 'drive' => 'Drive', 'fly' => 'Flight', 'rental' => 'Rental car', 'shuttle' => 'Shuttle', 'other' => 'Other']],
		'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Stacker truck & trailer to COTA'],
		'asset_id' => ['label' => 'Vehicle', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets(['truck', 'trailer', 'other'])],
		'people_text' => ['label' => 'Who', 'max' => 255, 'placeholder' => 'Randy, Samuel'],
		'from_place' => ['label' => 'From', 'max' => 160],
		'to_place' => ['label' => 'To', 'max' => 160],
		'depart_at' => ['label' => 'Departs', 'type' => 'datetime', 'help' => 'Track local time'],
		'arrive_at' => ['label' => 'Arrives', 'type' => 'datetime'],
		'carrier' => ['label' => 'Airline / company', 'max' => 80],
		'reference' => ['label' => 'Flight / confirmation #', 'max' => 80],
		'distance_km' => ['label' => 'Distance', 'type' => 'distance'],
		'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	'defaults' => fn () => ['mode' => 'tow'],
	'trail' => $eventTrail('logistics', 'Logistics'),
];
