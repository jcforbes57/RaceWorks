<?php
declare(strict_types=1);

namespace RaceWorks;

// The lodging resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'lodgings',
	'label' => 'lodging',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'zone' => $eventZone,
	'fields' => fn () => [
		'kind' => ['label' => 'Type', 'type' => 'select', 'options' => ['hotel' => 'Hotel', 'rental' => 'Rental house (Airbnb, VRBO)', 'camping' => 'Camping / RV', 'other' => 'Other']],
		'name' => ['label' => 'Name', 'required' => true, 'max' => 160],
		'address' => ['label' => 'Address', 'max' => 255, 'wide' => true],
		'check_in_at' => ['label' => 'Check-in', 'type' => 'datetime'],
		'check_out_at' => ['label' => 'Check-out', 'type' => 'datetime'],
		'drive_minutes_to_track' => ['label' => 'Drive to track', 'type' => 'int', 'unit' => 'minutes'],
		'confirmation' => ['label' => 'Confirmation #', 'max' => 80],
		'url' => ['label' => 'Listing / booking URL', 'type' => 'url', 'max' => 500],
		'photo_url' => ['label' => 'Photo', 'type' => 'upload'],
		'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true, 'help' => 'Shown in the event doc, e.g. "Everyone has their own bedroom"'],
	],
	'defaults' => fn () => ['kind' => 'hotel'],
	'trail' => $eventTrail('logistics', 'Logistics'),
];
