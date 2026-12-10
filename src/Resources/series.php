<?php
declare(strict_types=1);

namespace RaceWorks;

// The series resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'series',
	'label' => 'series',
	'perm' => 'core.edit',
	'fields' => fn () => [
		'name' => ['label' => 'Series name', 'required' => true, 'max' => 120, 'placeholder' => 'World Racing League'],
		'short_name' => ['label' => 'Short name', 'max' => 20, 'placeholder' => 'WRL'],
		'website_url' => ['label' => 'Website', 'type' => 'url', 'max' => 255],
		'rulebook_url' => ['label' => 'Rule book', 'type' => 'upload', 'accept' => 'image,pdf', 'help' => 'Upload the PDF so the doc link never breaks.'],
		'race_control_sheet' => ['label' => 'Race control sheet', 'type' => 'url', 'max' => 255, 'wide' => true,
			'help' => 'Link to the series\' public Google Sheet of race-control messages (one tab per race day). Run sheets show its messages; each event day uses the tab named for that day, or the one picked on the event.'],
		'logo_url' => ['label' => 'Logo', 'type' => 'upload'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
		// Rules: run sheets and setups are checked against these.
		'min_weight_kg' => ['label' => 'Rules: minimum car weight', 'type' => 'weight', 'help' => 'Without driver'],
		'min_weight_driver_kg' => ['label' => 'Rules: minimum weight with driver', 'type' => 'weight'],
		'camber_front_min' => ['label' => 'Rules: front camber limit (°)', 'type' => 'decimal', 'placeholder' => '-4.5', 'help' => 'Most negative allowed'],
		'camber_rear_min' => ['label' => 'Rules: rear camber limit (°)', 'type' => 'decimal', 'placeholder' => '-3.5'],
		'rh_front_min_mm' => ['label' => 'Rules: front ride height minimum (mm)', 'type' => 'decimal'],
		'rh_rear_min_mm' => ['label' => 'Rules: rear ride height minimum (mm)', 'type' => 'decimal'],
		'cold_min_front_kpa' => ['label' => 'Rules: tire cold minimum, front', 'type' => 'pressure'],
		'cold_min_rear_kpa' => ['label' => 'Rules: tire cold minimum, rear', 'type' => 'pressure'],
		'hot_min_kpa' => ['label' => 'Rules: tire hot minimum', 'type' => 'pressure', 'help' => 'Track exceptions (e.g. 29 psi at Road America) go in the tire rules below or the run sheet'],
		'tire_rules' => ['label' => 'Rules: tire allocation and notes', 'type' => 'textarea', 'wide' => true, 'rows' => 5,
			'placeholder' => "Dry practice: 12 registered sets + joker\nDry Q+R: 3 sets + joker; R1 tire must be the Q tire"],
	],
	// Run sheets show the series' tire minimums.
	'after_save' => function (string $id): void {
		\RaceWorks\Plans::touchSeries(scope(), $id);
	},
	'trail' => fn () => [['Tracks', '/tracks'], ['Series', '/series']],
];
