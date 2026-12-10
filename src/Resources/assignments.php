<?php
declare(strict_types=1);

namespace RaceWorks;

// The assignments resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'event_assignments',
	'label' => 'roster spot',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'fields' => fn (?array $row, ?array $parent) => [
		'person_id' => ['label' => 'Person', 'type' => 'select', 'required' => true, 'blank' => 'Choose a person', 'options' => Lookup::people()],
		'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => 'Whole team', 'options' => Lookup::entries($parent['id'])],
		'position' => ['label' => 'Position', 'max' => 80, 'placeholder' => '#1 Mechanic & Crew Chief'],
		'pit_duty' => ['label' => 'Pit duty', 'max' => 80, 'placeholder' => 'Fire bottle'],
		'is_driver' => ['label' => 'Driver', 'type' => 'checkbox', 'check_label' => 'Driving at this event'],
		'sort_order' => ['label' => 'Order on roster', 'type' => 'int', 'help' => 'Lower numbers list first'],
		'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
	],
	'defaults' => fn () => ['sort_order' => 10],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		$exists = scope()->value(
			'SELECT id FROM event_assignments WHERE team_id = :team_id AND event_id = :event AND person_id = :person',
			['event' => $parent['id'], 'person' => $data['person_id'] ?? ''],
		);
		if ($exists && $exists !== ($row['id'] ?? null)) {
			$errors['person_id'] = 'That person is already on this roster.';
		}
		$person = scope()->find('people', $data['person_id'] ?? null);
		if ($row === null && $person !== null) {
			$data['position'] ??= $person['primary_role'];
			if (empty($data['is_driver']) && $person['is_driver']) {
				$data['is_driver'] = 1;
			}
		}
		$data['sort_order'] ??= 10;
		return $data;
	},
	// Run sheets read the event's drivers and their fuel rates.
	'after_save' => function (string $id, array $data, ?array $row, ?array $parent): void {
		\RaceWorks\Plans::touchEvent(scope(), (string) $parent['id']);
	},
	'trail' => $eventTrail('roster', 'Roster'),
];
