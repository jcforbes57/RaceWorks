<?php
declare(strict_types=1);

namespace RaceWorks;

// The blocks resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'text_blocks',
	'label' => 'text block',
	'perm' => 'logistics.edit',
	'parent' => ['key' => 'event_id', 'table' => 'events', 'optional' => true],
	'fields' => fn () => [
		'block_key' => ['label' => 'Section', 'type' => 'select', 'required' => true, 'options' => self::blockKeys()],
		'title' => ['label' => 'Heading', 'required' => true, 'max' => 120],
		'body' => ['label' => 'Text', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 10,
			'help' => 'Blank line = new paragraph. Lines starting with "- " become bullets. **bold**'],
		'sort_order' => ['label' => 'Order', 'type' => 'int'],
	],
	'defaults' => fn ($parent, $request) => [
		'block_key' => $request->query('key') ?? 'attire',
		'title' => self::blockKeys()[$request->query('key') ?? 'attire'] ?? '',
		'sort_order' => 10,
	],
	'prepare' => function (array $data): array {
		$data['sort_order'] ??= 10;
		return $data;
	},
	'trail' => fn (?array $row, ?array $parent) => $parent ? $eventTrail('logistics', 'Logistics')($row, $parent) : [['Settings', '/settings'], ['Doc text', '/settings/blocks']],
];
