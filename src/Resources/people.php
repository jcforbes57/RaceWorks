<?php
declare(strict_types=1);

namespace RaceWorks;

// The people resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'people',
	'label' => 'person',
	'perm' => 'core.edit',
	'fields' => function (?array $row) {
		$others = Lookup::people();
		if ($row !== null) {
			unset($others[$row['id']]);
		}
		return [
			'first_name' => ['label' => 'First name', 'required' => true, 'max' => 80],
			'last_name' => ['label' => 'Last name', 'max' => 80],
			'nickname' => ['label' => 'Goes by', 'max' => 60, 'help' => 'Shown on the lap log and roster when set'],
			'email' => ['label' => 'Email', 'type' => 'email', 'max' => 190],
			'phone' => ['label' => 'Phone', 'type' => 'tel', 'max' => 40],
			'primary_role' => ['label' => 'Primary role', 'max' => 80, 'placeholder' => 'Mechanic'],
			'secondary_role' => ['label' => 'Secondary role', 'max' => 80],
			'is_crew' => ['label' => 'Crew', 'type' => 'checkbox', 'check_label' => 'Works events as crew'],
			'is_driver' => ['label' => 'Driver', 'type' => 'checkbox', 'check_label' => 'Drives'],
			'is_client' => ['label' => 'Client', 'type' => 'checkbox', 'check_label' => 'Owns or rents a car'],
			'shirt_size' => ['label' => 'Shirt size', 'max' => 10],
			'fav_snacks' => ['label' => 'Favorite snacks', 'max' => 255],
			'fav_drinks' => ['label' => 'Favorite drinks', 'max' => 255],
			'coffee' => ['label' => 'Coffee drinker', 'type' => 'select', 'blank' => '—', 'options' => ['yes' => 'Yes', 'no' => 'No']],
			'fav_driver_id' => ['label' => 'Favorite driver', 'type' => 'select', 'blank' => '—', 'options' => Lookup::drivers()],
			'roommate_id' => ['label' => 'Hotel roommate preference', 'type' => 'select', 'blank' => '—', 'options' => $others],
			'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
		] + ($row !== null ? ['is_active' => ['label' => 'Active', 'type' => 'checkbox', 'check_label' => 'Show in pick lists']] : []);
	},
	'defaults' => fn () => ['is_crew' => 1],
	'trail' => fn (?array $row) => array_merge([['People', '/people']], $row ? [[person_name($row), '/people/' . $row['id']]] : []),
	'plural' => 'people',
	'bulk' => $active('people'),
	'after_delete' => fn () => '/people',
];
