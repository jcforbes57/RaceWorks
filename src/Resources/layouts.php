<?php
declare(strict_types=1);

namespace RaceWorks;

// The layouts resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'track_layouts',
	'label' => 'layout',
	'perm' => 'core.edit',
	'parent' => ['key' => 'track_id', 'table' => 'tracks'],
	// A shared track's layouts are changed only by a RaceWorks admin, like the track (Tracks::requireEditable).
	'guard' => fn (?array $row, ?array $parent) => $parent === null ? null : Tracks::requireEditable($parent + ['own' => true]),
	'fields' => fn () => [
		'name' => ['label' => 'Layout name', 'required' => true, 'max' => 80, 'placeholder' => 'Full course'],
		'length_km' => ['label' => 'Length', 'type' => 'distance', 'required' => true, 'decimals' => 3],
		'turns' => ['label' => 'Turns', 'type' => 'int'],
		'direction' => ['label' => 'Direction', 'type' => 'select', 'blank' => '—', 'options' => ['cw' => 'Clockwise', 'ccw' => 'Counter-clockwise']],
		'is_default' => ['label' => 'Default layout', 'type' => 'checkbox', 'check_label' => 'Use for new events at this track'],
		'map_url' => ['label' => 'Layout map', 'type' => 'upload', 'help' => 'Shown instead of the track map for events on this layout.'],
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	'defaults' => fn () => ['name' => 'Full course'],
	'after_save' => function (string $id, array $data, ?array $row, ?array $parent): void {
		if (!empty($data['is_default'])) {
			scope()->execute(
				'UPDATE track_layouts SET is_default = 0 WHERE team_id = :team_id AND track_id = :track AND id <> :id',
				['track' => $parent['id'], 'id' => $id],
			);
		}
	},
	'trail' => fn (?array $row, ?array $parent) => [['Tracks', '/tracks'], [$parent['name'] ?? 'Track', '/tracks/' . ($parent['id'] ?? '')]],
];
