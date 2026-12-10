<?php
declare(strict_types=1);

namespace RaceWorks;

// The fuel-jugs resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'fuel_jugs',
	'label' => 'fuel jug',
	'perm' => 'garage.edit',
	'fields' => fn (?array $row) => [
		'label' => ['label' => 'Jug number', 'required' => true, 'max' => 20, 'placeholder' => '1', 'help' => 'The number painted on the jug'],
		'serial' => ['label' => 'Serial number', 'max' => 60],
		'capacity_l' => ['label' => 'Size', 'type' => 'volume', 'required' => true, 'placeholder' => '8'],
		'empty_kg' => ['label' => 'Dry weight', 'type' => 'weight', 'help' => 'Weight of the empty jug. Needed to show how full it was; fuel used works without it.'],
		'sort_order' => ['label' => 'Order', 'type' => 'int', 'help' => 'Order on the weighing sheet'],
		'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
	] + ($row !== null ? ['is_active' => ['label' => 'In use', 'type' => 'checkbox', 'check_label' => 'Show on weighing sheets']] : []),
	'defaults' => fn () => ['sort_order' => ((int) scope()->value('SELECT COALESCE(MAX(sort_order), 0) FROM fuel_jugs WHERE team_id = :team_id')) + 10],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$dupe = scope()->value('SELECT id FROM fuel_jugs WHERE team_id = :team_id AND label = :label', ['label' => $data['label'] ?? '']);
		if ($dupe && $dupe !== ($row['id'] ?? null)) {
			$errors['label'] = 'Another jug already has that number.';
		}
		$data['sort_order'] ??= 0;
		return $data;
	},
	// Every run sheet in jug mode reads the jugs.
	'after_save' => function (): void {
		\RaceWorks\Plans::touchTeam(scope());
	},
	'trail' => fn () => [['Parts', '/parts'], ['Fuel jugs', '/parts/jugs']],
	'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM fuel_stop_jugs WHERE team_id = :team_id AND jug_id = :id', ['id' => $row['id']]) > 0
		? 'This jug has been weighed at a stop, so it is kept for that record. Untick "In use" to hide it.' : null,
];
