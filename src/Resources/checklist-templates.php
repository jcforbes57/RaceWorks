<?php
declare(strict_types=1);

namespace RaceWorks;

// The checklist-templates resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'checklists',
	'label' => 'checklist template',
	'perm' => 'jobs.edit',
	'fields' => fn () => [
		'title' => ['label' => 'Name', 'required' => true, 'max' => 160, 'placeholder' => 'Between sessions — 718 Cayman'],
		'used_when' => self::usedWhenField(),
		'definition' => ['label' => 'Items', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 30,
			'help' => '"## Section" starts a section; then one item per line. Add options after a bar: | note: 140 Nm   | input: mm   | input: mm | fields: FA 1, FA 2   | text   | choice: Save, Discard   | link: pumpout / fuel_next / tires_next / pressures_next / pitlane (these fill in the run sheets).'],
	],
	'defaults' => fn () => ['definition' => \RaceWorks\Checklist::WORK_LIST_718],
	'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
		if (!empty($data['definition']) && \RaceWorks\Checklist::parse($data['definition']) === []) {
			$errors['definition'] = 'No items found. Put one item per line.';
		}
		$data['is_template'] = 1;
		return $data;
	},
	'trail' => fn () => [['Jobs', '/jobs'], ['Checklists', '/checklists']],
];
