<?php
declare(strict_types=1);

namespace RaceWorks;

// The parts resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'parts',
	'label' => 'part',
	'perm' => 'garage.edit',
	'fields' => fn () => [
		'part_type_id' => ['label' => 'Type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
		'serial' => ['label' => 'Serial number', 'required' => true, 'max' => 60],
		'brand' => ['label' => 'Brand', 'max' => 60],
		'model' => ['label' => 'Model / compound', 'max' => 80],
		'size' => ['label' => 'Size', 'max' => 60],
		'purchased_on' => ['label' => 'Purchased', 'type' => 'date'],
		'cost' => ['label' => 'Cost', 'type' => 'decimal', 'unit' => '$'],
		'vendor' => ['label' => 'Vendor', 'max' => 80],
		'initial_km' => ['label' => 'Distance already on it', 'type' => 'distance', 'help' => 'For used parts entered part-way through their life'],
		'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Leave blank to use the part type\'s value'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
		'retired_on' => ['label' => 'Retired on', 'type' => 'date', 'help' => 'Set when the part is scrapped or sold'],
		'retired_reason' => ['label' => 'Retired because', 'max' => 255],
	],
	// The serial starts as the next in the type's series (PartNaming): 979-T24FL → 979-T25FL.
	'defaults' => fn ($parent, $request) => ['part_type_id' => $request->query('type'), 'initial_km' => 0]
		+ ($request->query('type') ? ['serial' => \RaceWorks\PartNaming::nextSerial(scope(), (string) $request->query('type'))] : []),
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$dupe = scope()->value(
			'SELECT id FROM parts WHERE team_id = :team_id AND part_type_id = :type AND serial = :serial',
			['type' => $data['part_type_id'] ?? '', 'serial' => $data['serial'] ?? ''],
		);
		if ($dupe && $dupe !== ($row['id'] ?? null)) {
			$errors['serial'] = 'A part of this type already has that serial number.';
		}
		$data['initial_km'] ??= 0;
		return $data;
	},
	'trail' => fn (?array $row) => array_merge([['Parts', '/parts']], $row ? [[$row['serial'], '/parts/' . $row['id']]] : []),
	'bulk' => $retire('parts'),
	'after_delete' => fn () => '/parts',
];
