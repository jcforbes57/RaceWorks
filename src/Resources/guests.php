<?php
declare(strict_types=1);

namespace RaceWorks;

// The guests resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'lodging_guests',
	'label' => 'room assignment',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'lodging_id', 'table' => 'lodgings'],
	'fields' => fn (?array $row, ?array $parent) => [
		'person_id' => ['label' => 'Person', 'type' => 'select', 'required' => true, 'blank' => 'Choose a person',
			'options' => Lookup::eventPeople($parent['event_id']) ?: Lookup::people()],
		'room' => ['label' => 'Room', 'max' => 60, 'placeholder' => 'Bedroom 2'],
	],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$exists = scope()->value(
			'SELECT id FROM lodging_guests WHERE team_id = :team_id AND lodging_id = :lodging AND person_id = :person',
			['lodging' => $parent['id'], 'person' => $data['person_id'] ?? ''],
		);
		if ($exists && $exists !== ($row['id'] ?? null)) {
			$errors['person_id'] = 'That person already has a room here.';
		}
		return $data;
	},
	'trail' => fn (?array $row, ?array $parent) => $eventTrail('logistics', 'Logistics')(null, scope()->find('events', (string) ($parent['event_id'] ?? ''))),
];
