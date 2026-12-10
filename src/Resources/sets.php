<?php
declare(strict_types=1);

namespace RaceWorks;

// The sets resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'part_sets',
	'label' => 'set',
	'perm' => 'garage.edit',
	'fields' => fn () => [
		'part_type_id' => ['label' => 'Part type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
		'axle' => ['label' => 'Axle', 'type' => 'select', 'blank' => 'All four corners', 'options' => ['front' => 'Front axle (FL, FR)', 'rear' => 'Rear axle (RL, RR)'],
			'help' => 'Brake pads and discs: one set per axle. Tires and wheels: all four corners.'],
		'name' => ['label' => 'Set name', 'required' => true, 'max' => 60, 'placeholder' => 'Set 12'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
		'retired_on' => ['label' => 'Retired on', 'type' => 'date'],
	],
	// Pads and discs need an axle; other sets cover every corner.
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$category = scope()->value('SELECT category FROM part_types WHERE team_id = :team_id AND id = :id', ['id' => $data['part_type_id'] ?? '']);
		$axleType = in_array($category, \RaceWorks\Garage::AXLE_CATEGORIES, true);
		if ($axleType && empty($data['axle'])) {
			$errors['axle'] = 'Brake pads and discs come in axle sets: choose front or rear.';
		}
		if (!$axleType) {
			$data['axle'] = null;
		}
		return $data;
	},
	'trail' => fn (?array $row) => array_merge([['Parts', '/parts'], ['Sets', '/parts/sets']], $row ? [[$row['name'], '/sets/' . $row['id']]] : []),
	'bulk' => $retire('part_sets'),
	'after_delete' => fn () => '/parts/sets',
];
