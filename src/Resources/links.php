<?php
declare(strict_types=1);

namespace RaceWorks;

// The links resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'event_links',
	'label' => 'link',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events'],
	'fields' => fn () => [
		'label' => ['label' => 'Label', 'required' => true, 'max' => 120, 'placeholder' => 'Series Rule Book'],
		'link_text' => ['label' => 'Link text', 'max' => 160, 'placeholder' => '2026 WRL Rule Book'],
		'url' => ['label' => 'URL', 'type' => 'url', 'required' => true, 'max' => 500],
		'sort_order' => ['label' => 'Order', 'type' => 'int'],
	],
	'defaults' => fn () => ['sort_order' => 10],
	'prepare' => function (array $data): array {
		$data['sort_order'] ??= 10;
		return $data;
	},
	'trail' => $eventTrail('logistics', 'Logistics'),
];
