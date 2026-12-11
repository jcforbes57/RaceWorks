<?php
declare(strict_types=1);

namespace RaceWorks;

// The setup-templates resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'setup_templates',
	'label' => 'setup sheet template',
	'perm' => 'setups.edit',
	'fields' => fn () => [
		'name' => ['label' => 'Name', 'required' => true, 'max' => 120, 'placeholder' => 'GT4 Clubsport sheet'],
		'conditions' => ['label' => 'Measured with', 'max' => 255, 'wide' => true, 'placeholder' => 'No fuel (tank and pot drained), ARBs disconnected, driver weight in',
			'help' => 'Shown on every setup from this sheet, and the default for new ones.'],
		'definition' => ['label' => 'Fields', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 26,
			'help' => '"## Section" starts a section. Then one field per line:  Label | unit | corners  (or axle; or front or rear for one value drawn at that end of the printed car; or leave blank for one value listed under the car). Renaming a field starts a new history for it.'],
	],
	'defaults' => fn () => ['name' => 'Standard sheet', 'definition' => \RaceWorks\SetupSheet::DEFAULT_TEMPLATE],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		if (!empty($data['definition']) && \RaceWorks\SetupSheet::parse($data['definition']) === []) {
			$errors['definition'] = 'No fields found. Put one field per line, like "Camber | deg | corners".';
		}
		return $data;
	},
	'trail' => fn () => [['Setups', '/setups'], ['Templates', '/setups/templates']],
	'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM setups WHERE team_id = :team_id AND template_id = :id', ['id' => $row['id']]) > 0
		? 'Setups were recorded with this template, so it is kept for their history.' : null,
];
