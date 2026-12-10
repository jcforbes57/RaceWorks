<?php
declare(strict_types=1);

namespace RaceWorks;

// The part-types resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'part_types',
	'label' => 'part type',
	'perm' => 'garage.edit',
	'fields' => fn () => [
		'name' => ['label' => 'Name', 'required' => true, 'max' => 60, 'placeholder' => 'Tire'],
		'category' => ['label' => 'Kind', 'type' => 'select', 'options' => ['tire' => 'Tire (inside / center / outside tread)', 'wheel' => 'Wheel (tires mount on it)', 'brake_disc' => 'Brake disc (thickness)', 'brake_pad' => 'Brake pad (thickness)', 'other' => 'Other']],
		'positions' => ['label' => 'Positions', 'required' => true, 'max' => 120, 'help' => 'Comma-separated, e.g. FL,FR,RL,RR'],
		'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Parts past this distance are flagged'],
		'min_wear_mm' => ['label' => 'Minimum tread / thickness', 'type' => 'tread', 'help' => 'Readings below this are flagged'],
		'sort_order' => ['label' => 'Order', 'type' => 'int'],
	],
	'defaults' => fn () => ['positions' => 'FL,FR,RL,RR', 'category' => 'tire', 'sort_order' => 10],
	'prepare' => function (array $data): array {
		$positions = array_filter(array_map(fn ($p) => strtoupper(trim($p)), explode(',', (string) ($data['positions'] ?? ''))));
		$data['positions'] = implode(',', array_unique($positions));
		$data['sort_order'] ??= 10;
		return $data;
	},
	'trail' => fn () => [['Parts', '/parts'], ['Part types', '/parts/types']],
	'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM parts WHERE team_id = :team_id AND part_type_id = :id', ['id' => $row['id']]) > 0
		? 'Parts of this type exist. Retire or delete them first.' : null,
];
