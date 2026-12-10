<?php
declare(strict_types=1);

namespace RaceWorks;

// The entries resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'event_entries',
	'label' => 'car entry',
	'perm' => 'core.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'fields' => fn () => [
		'asset_id' => ['label' => 'Car', 'type' => 'select', 'required' => true, 'blank' => 'Choose a car', 'options' => Lookup::assets(['car'])],
		'class_name' => ['label' => 'Class', 'max' => 40, 'placeholder' => 'GTO'],
		'race_number' => ['label' => 'Race number', 'max' => 10, 'placeholder' => '979'],
		'garage' => ['label' => 'Garage / paddock spot', 'max' => 40],
		'engineer_person_id' => ['label' => 'Engineer', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'data_engineer_person_id' => ['label' => 'Data engineer', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'mechanic_person_id' => ['label' => '#1 mechanic', 'type' => 'select', 'blank' => '—', 'options' => Lookup::people()],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$exists = scope()->value(
			'SELECT id FROM event_entries WHERE team_id = :team_id AND event_id = :event AND asset_id = :asset',
			['event' => $parent['id'], 'asset' => $data['asset_id'] ?? ''],
		);
		if ($exists && $exists !== ($row['id'] ?? null)) {
			$errors['asset_id'] = 'That car is already entered in this event.';
		}
		if (empty($data['race_number']) && !empty($data['asset_id'])) {
			$data['race_number'] = scope()->value('SELECT default_number FROM assets WHERE id = :id AND team_id = :team_id', ['id' => $data['asset_id']]);
		}
		return $data;
	},
	'trail' => $eventTrail('', ''),
];
