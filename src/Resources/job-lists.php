<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;

// The job-lists resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'job_lists',
	'label' => 'job list',
	'perm' => 'jobs.edit',
	'fields' => fn () => [
		'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Pre-event prep'],
		'event_id' => ['label' => 'Event', 'type' => 'select', 'blank' => '—', 'options' => Lookup::upcomingEvents()],
		'asset_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets()],
		'is_template' => ['label' => 'Template', 'type' => 'checkbox', 'check_label' => 'Reusable template (copied, never checked off)'],
		'used_when' => self::usedWhenField(),
		'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
	],
	'defaults' => fn ($parent, $request) => [
		'event_id' => $request->query('event_id'),
		'asset_id' => $request->query('asset_id'),
		'is_template' => $request->query('template') ? 1 : 0,
	],
	'trail' => fn (?array $row) => array_merge([['Jobs', '/jobs']], $row ? [[$row['title'], '/job-lists/' . $row['id']]] : []),
	'bulk' => [
		'archive' => ['label' => 'Archive', 'done' => 'archived', 'columns' => ['archived_at'],
			'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => Time::nowUtc()])],
		'restore' => ['label' => 'Restore', 'done' => 'restored', 'columns' => ['archived_at'],
			'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => null])],
	],
	'after_delete' => fn () => '/jobs',
];
