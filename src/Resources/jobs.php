<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

// The jobs resource (Resources::get).
// Resources::define() includes this file in place, so $eventZone, $today, $retire, $active, $jobsResync, $jobFamily
// and $eventTrail come from there, and self:: is Resources.
return [
	'table' => 'jobs',
	'label' => 'job',
	'perm' => 'jobs.edit',
	'parent' => ['key' => 'list_id', 'table' => 'job_lists'],
	'fields' => function (?array $row, ?array $parent) {
		$listId = $row['list_id'] ?? $parent['id'] ?? null;
		$hasSubs = $row && scope()->value('SELECT 1 FROM jobs WHERE team_id = :team_id AND parent_id = :id LIMIT 1', ['id' => $row['id']]);
		// Headings it could go under: top-level jobs of the same list (one level only).
		$headings = $listId && !$hasSubs ? options(scope()->all(
			'SELECT id, title FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id IS NULL AND id <> :me ORDER BY sort_order',
			['list' => $listId, 'me' => $row['id'] ?? ''],
		), 'title') : [];
		return [
			'title' => ['label' => 'Job', 'required' => true, 'max' => 200, 'wide' => true],
			'details' => ['label' => 'Details', 'type' => 'textarea', 'wide' => true],
		] + ($headings ? ['parent_id' => ['label' => 'Under', 'type' => 'select', 'blank' => '— Top level', 'options' => $headings,
			'help' => 'Make this a sub-job of another job']] : []) + [
			'assignee_person_id' => ['label' => 'Assigned to', 'type' => 'select', 'blank' => 'Anyone', 'options' => Lookup::people()],
			'status' => ['label' => 'Status', 'type' => 'select', 'options' => ['todo' => 'To do', 'doing' => 'In progress', 'done' => 'Done'],
				'help' => $hasSubs ? 'Done ticks all its sub-jobs; it ticks itself when they are all done.' : null],
			'due_date' => ['label' => 'Due', 'type' => 'date'],
		];
	},
	'defaults' => fn () => ['status' => 'todo'],
	// Sub-jobs, below the form when editing (add them the same way as on the list).
	'below' => fn (array $row) => partial('jobs/_subjobs', ['job' => $row]),
	'after_save' => function (string $id, array $data, ?array $row): void {
		$job = scope()->find('jobs', $id);
		// A heading's status carries to its sub-jobs; a sub-job's moves its heading.
		if ($row && ($row['status'] === 'done') !== ($job['status'] === 'done')) {
			\RaceWorks\Jobs::setDone(scope(), $job, $job['status'] === 'done');
		}
		foreach (array_unique(array_filter([$row['parent_id'] ?? null, $job['parent_id']])) as $parentId) {
			\RaceWorks\Jobs::syncParent(scope(), $parentId);
		}
	},
	'after_delete' => function (array $row) {
		if ($row['parent_id']) {
			\RaceWorks\Jobs::syncParent(scope(), $row['parent_id']);
		}
		return '/job-lists/' . $row['list_id'];
	},
	'prepare' => function (array $data, ?array $row): array {
		if ($row === null) {
			// New jobs go at the end of their level.
			$data['sort_order'] = 10 + (int) scope()->value(
				'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
				['list' => $data['list_id'] ?? '', 'parent' => $data['parent_id'] ?? null],
			);
		} elseif (($data['parent_id'] ?? null) !== $row['parent_id']) {
			// Moved under another heading (or back to the top): to the end there.
			$data['sort_order'] = 10 + (int) scope()->value(
				'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
				['list' => $row['list_id'], 'parent' => $data['parent_id'] ?? null],
			);
		}
		// Keep "who finished it and when" in step with the status.
		if (($data['status'] ?? '') === 'done' && ($row === null || $row['status'] !== 'done')) {
			$data['done_at'] = gmdate('Y-m-d H:i:s');
			$data['done_by'] = \RaceWorks\Core\Auth::userId();
		} elseif (($data['status'] ?? '') !== 'done') {
			$data['done_at'] = null;
			$data['done_by'] = null;
		}
		return $data;
	},
	'trail' => fn (?array $row, ?array $parent) => [['Jobs', '/jobs'], [$parent['title'] ?? 'Job list', '/job-lists/' . ($parent['id'] ?? $row['list_id'] ?? '')]],
	'bulk' => [
		'done' => ['label' => 'Done', 'done' => 'marked done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
			'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, true)],
		'undone' => ['label' => 'Not done', 'done' => 'marked not done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
			'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, false)],
		'delete' => ['label' => 'Delete', 'done' => 'deleted', 'run' => 'delete', 'confirm' => true, 'kind' => 'danger'],
	],
];
