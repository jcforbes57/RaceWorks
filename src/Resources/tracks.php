<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Time;

// The tracks resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'tracks',
	'label' => 'track',
	'perm' => 'core.edit',
	'fields' => fn (?array $row) => [
		'name' => ['label' => 'Track name', 'required' => true, 'max' => 120],
		'short_name' => ['label' => 'Short name', 'max' => 20, 'help' => 'Used where space is tight, e.g. CMP or VIR'],
		'city' => ['label' => 'City', 'max' => 80],
		'state' => ['label' => 'State / region', 'max' => 40],
		'address' => ['label' => 'Street address', 'max' => 255],
		'postal_code' => ['label' => 'ZIP / postal code', 'max' => 20],
		'timezone' => ['label' => 'Time zone', 'type' => 'select', 'options' => Time::zoneOptions(), 'required' => true,
			'help' => 'Session and schedule times at this track are shown in this zone'],
		'latitude' => ['label' => 'Latitude', 'type' => 'decimal', 'decimals' => 6, 'placeholder' => '30.1328',
			'help' => 'For the weather forecast. Leave blank to look it up from the city (right-click the track in a map to copy exact numbers).'],
		'longitude' => ['label' => 'Longitude', 'type' => 'decimal', 'decimals' => 6, 'placeholder' => '-97.6411'],
		'distance_from_base_km' => ['label' => 'Distance from shop', 'type' => 'distance'],
		'drive_minutes_from_base' => ['label' => 'Drive time from shop', 'type' => 'int', 'unit' => 'minutes'],
		'website_url' => ['label' => 'Website', 'type' => 'url', 'max' => 255],
		'logo_url' => ['label' => 'Logo', 'type' => 'upload'],
		'map_url' => ['label' => 'Track map', 'type' => 'upload'],
		'paddock_map_url' => ['label' => 'Paddock map', 'type' => 'upload'],
	] + ($row === null ? [
		'first_layout_length' => ['label' => 'Track length', 'type' => 'distance', 'virtual' => true,
			'help' => 'Creates the "Full course" layout. Add more layouts on the track page.'],
	] : []) + [
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	'defaults' => fn () => ['timezone' => tz()],
	// A new city with the old coordinates left as they were: forget them, so
	// the forecast looks the new place up instead of using the old position.
	'prepare' => function (array $data, ?array $row): array {
		if ($row && ($data['city'] ?? null) !== $row['city']
			&& (float) ($data['latitude'] ?? 0) === (float) $row['latitude'] && (float) ($data['longitude'] ?? 0) === (float) $row['longitude']) {
			$data['latitude'] = $data['longitude'] = null;
		}
		return $data;
	},
	'after_save' => function (string $id, array $data, ?array $row, ?array $parent, array $extra): void {
		if ($row === null && !empty($extra['first_layout_length'])) {
			scope()->insert('track_layouts', [
				'track_id' => $id,
				'name' => 'Full course',
				'length_km' => $extra['first_layout_length'],
				'is_default' => 1,
			]);
		}
	},
	'trail' => fn (?array $row) => array_merge([['Tracks', '/tracks']], $row ? [[$row['name'], '/tracks/' . $row['id']]] : []),
	'after_delete' => fn () => '/tracks',
	'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM events WHERE team_id = :team_id AND track_id = :id', ['id' => $row['id']]) > 0
		? 'Events use this track. Change or delete those events first.' : null,
];
