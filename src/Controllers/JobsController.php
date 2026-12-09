<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Lookup;

/**
 * Job lists: prep before an event, work between sessions, teardown after.
 * Checking a job off is one tap (a small POST form), so it works on a phone
 * with greasy fingers.
 */
final class JobsController {
	public function index(Request $request): string {
		$lists = scope()->all(
			"SELECT l.*, e.name AS event_name, e.start_date, a.nickname,
				" . \RaceWorks\Jobs::countsSql() . "
			 FROM job_lists l
			 LEFT JOIN events e ON e.id = l.event_id
			 LEFT JOIN assets a ON a.id = l.asset_id
			 WHERE l.team_id = :team_id
			 ORDER BY l.is_template, l.archived_at IS NOT NULL, e.start_date IS NULL, e.start_date, l.created_at DESC"
		);
		$mine = [];
		$personId = Auth::personId();
		if ($personId !== null) {
			$mine = scope()->all(
				"SELECT j.*, l.title AS list_title, pj.title AS parent_title FROM jobs j JOIN job_lists l ON l.id = j.list_id
				 LEFT JOIN jobs pj ON pj.id = j.parent_id
				 WHERE j.team_id = :team_id AND j.assignee_person_id = :person AND j.status <> 'done' AND l.is_template = 0 AND l.archived_at IS NULL
				 AND " . \RaceWorks\Jobs::LEAF . "
				 ORDER BY j.due_date IS NULL, j.due_date, j.sort_order",
				['person' => $personId],
			);
		}
		return view('jobs/index', [
			'title' => 'Jobs',
			'nav' => 'jobs',
			'lists' => $lists,
			'mine' => $mine,
			'hasPerson' => $personId !== null,
		]);
	}

	public function show(Request $request, string $id): string {
		$list = scope()->findOrFail('job_lists', $id);
		$jobs = scope()->all(
			"SELECT j.*, p.first_name, p.last_name, p.nickname, u.name AS done_by_name
			 FROM jobs j
			 LEFT JOIN people p ON p.id = j.assignee_person_id
			 LEFT JOIN users u ON u.id = j.done_by
			 WHERE j.team_id = :team_id AND j.list_id = :list
			 ORDER BY j.sort_order, j.created_at",
			['list' => $id],
		);
		// Top-level jobs (open first, done at the bottom), each with its sub-jobs in order.
		$children = [];
		foreach ($jobs as $j) {
			if ($j['parent_id']) {
				$children[$j['parent_id']][] = $j;
			}
		}
		$top = array_values(array_filter($jobs, fn ($j) => !$j['parent_id']));
		usort($top, fn ($a, $b) => [$a['status'] === 'done', $a['sort_order']] <=> [$b['status'] === 'done', $b['sort_order']]);
		$event = $list['event_id'] ? scope()->find('events', $list['event_id']) : null;
		$asset = $list['asset_id'] ? scope()->find('assets', $list['asset_id']) : null;
		$people = $event ? (Lookup::eventPeople($event['id']) ?: Lookup::people()) : Lookup::people();
		return view('jobs/show', [
			'title' => $list['title'],
			'nav' => 'jobs',
			'list' => $list,
			'jobs' => $jobs,
			'top' => $top,
			'children' => $children,
			'canNest' => \RaceWorks\Jobs::hasDashes($jobs),
			'event' => $event,
			'asset' => $asset,
			'people' => $people,
			'events' => Lookup::upcomingEvents(),
			'cars' => Lookup::assets(['car']),
		]);
	}

	/** Quick add from the bottom of a list: title (+ optional assignee). */
	public function quickAdd(Request $request, string $id): Response {
		$list = scope()->findOrFail('job_lists', $id);
		$titles = array_filter(array_map('trim', preg_split('/\R/', $request->str('title'))));
		$assignee = $request->str('assignee_person_id');
		if ($assignee !== '' && scope()->find('people', $assignee) === null) {
			$assignee = '';
		}
		// Sub-jobs of a job on this list (one level: a sub-job can't have its own).
		$parent = $request->str('parent_id') !== '' ? scope()->find('jobs', $request->str('parent_id')) : null;
		if ($parent && ($parent['list_id'] !== $list['id'] || $parent['parent_id'] !== null)) {
			$parent = null;
		}
		$order = (int) scope()->value(
			'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
			['list' => $id, 'parent' => $parent['id'] ?? null],
		);
		foreach ($titles as $title) {
			$order += 10;
			scope()->insert('jobs', [
				'list_id' => $list['id'],
				'parent_id' => $parent['id'] ?? null,
				'title' => mb_substr($title, 0, 200),
				'assignee_person_id' => $assignee !== '' ? $assignee : ($parent['assignee_person_id'] ?? null),
				'sort_order' => $order,
			]);
		}
		if ($parent && $titles) {
			\RaceWorks\Jobs::syncParent(scope(), $parent['id']);   // a new open sub-job reopens a done heading
		}
		if (!$titles) {
			flash('Type a job first.', 'warn');
		}
		return redirect(safe_next($request->str('back'), '/job-lists/' . $id));
	}

	/** Tick or untick a job. */
	public function toggle(Request $request, string $id): Response {
		$job = scope()->findOrFail('jobs', $id);
		scope()->transaction(fn ($s) => \RaceWorks\Jobs::setDone($s, $job, $job['status'] !== 'done'));
		return redirect(safe_next($request->str('back'), '/job-lists/' . $job['list_id']));
	}

	/** Copy a template (or any list) into a new list for an event and/or car. */
	public function copy(Request $request, string $id): Response {
		$source = scope()->findOrFail('job_lists', $id);
		$eventId = $request->str('event_id');
		$assetId = $request->str('asset_id');
		$event = $eventId !== '' ? scope()->find('events', $eventId) : null;
		$asset = $assetId !== '' ? scope()->find('assets', $assetId) : null;
		$title = trim($source['title'] . ' — ' . implode(' · ', array_filter([$event['name'] ?? null, $asset['nickname'] ?? null])), ' —');
		$newId = self::copyList($source, $title, $event['id'] ?? null, $asset['id'] ?? null, false);
		flash('List created from ' . $source['title'] . '.');
		return redirect('/job-lists/' . $newId);
	}

	/** Save a working list as a template: same jobs and sub-jobs, all to do, no event or car. */
	public function saveTemplate(Request $request, string $id): Response {
		$source = scope()->findOrFail('job_lists', $id);
		$title = trim(mb_substr($request->str('title'), 0, 160));
		if ($title === '') {
			flash('Give the template a name.', 'warn');
			return redirect('/job-lists/' . $id);
		}
		$newId = self::copyList($source, $title, null, null, true);
		flash('Saved as the template "' . $title . '". Use it from Jobs → Templates for the next event.');
		return redirect('/job-lists/' . $newId);
	}

	/**
	 * Copy a list's jobs (and sub-jobs) into a new list: a template made into
	 * a working list, or a working list saved as a template. The copy starts
	 * fresh: every job to do, nothing ticked.
	 */
	private static function copyList(array $source, string $title, ?string $eventId, ?string $assetId, bool $template): string {
		return scope()->transaction(function ($s) use ($source, $title, $eventId, $assetId, $template) {
			$newId = $s->insert('job_lists', [
				'title' => mb_substr($title, 0, 160),
				'event_id' => $eventId,
				'asset_id' => $assetId,
				'is_template' => $template ? 1 : 0,
				'used_when' => $source['used_when'] ?? null,
				'notes' => $source['notes'],
			]);
			// Headings first, so each sub-job can point at its new heading.
			$jobs = $s->all('SELECT * FROM jobs WHERE team_id = :team_id AND list_id = :list ORDER BY parent_id IS NOT NULL, sort_order', ['list' => $source['id']]);
			$newIds = [];
			foreach ($jobs as $job) {
				$newIds[$job['id']] = $s->insert('jobs', [
					'list_id' => $newId,
					'parent_id' => $job['parent_id'] ? ($newIds[$job['parent_id']] ?? null) : null,
					'title' => $job['title'],
					'details' => $job['details'],
					'assignee_person_id' => $job['assignee_person_id'],
					'sort_order' => $job['sort_order'],
				], false);
			}
			return $newId;
		});
	}

	/** A template name for a working list: its name without the " — event · car" part. */
	public static function templateName(array $list): string {
		if (($list['event_id'] || $list['asset_id']) && ($cut = mb_strrpos($list['title'], ' — ')) !== false) {
			return mb_substr($list['title'], 0, $cut);
		}
		return $list['title'];
	}

	/** Turn "-" lines into sub-jobs of the heading above them. */
	public function nest(Request $request, string $id): Response {
		$list = scope()->findOrFail('job_lists', $id);
		$n = scope()->transaction(fn ($s) => \RaceWorks\Jobs::nestDashes($s, $list['id']));
		flash($n ? plural($n, 'line') . ' made into sub-jobs.' : 'No "-" lines under a heading to nest.');
		return redirect('/job-lists/' . $id);
	}

	/**
	 * New order after a drag: {parent_id: null | job id, ids: [...]}, the
	 * jobs of one level in their new order. Only jobs of that list and level
	 * are touched.
	 */
	public function order(Request $request, string $id): Response {
		$list = scope()->findOrFail('job_lists', $id);
		$body = $request->json();
		$parent = is_string($body['parent_id'] ?? null) ? $body['parent_id'] : null;
		$ids = array_values(array_filter((array) ($body['ids'] ?? []), 'is_string'));
		$level = scope()->column(
			'SELECT id FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
			['list' => $list['id'], 'parent' => $parent],
		);
		if (!$ids || array_diff($ids, $level)) {
			return Response::json(['error' => 'Those jobs aren\'t one level of this list.'], 400);
		}
		scope()->transaction(function ($s) use ($ids) {
			foreach ($ids as $i => $jobId) {
				$s->update('jobs', $jobId, ['sort_order' => ($i + 1) * 10], false);
			}
		});
		return Response::json(['ok' => true]);
	}

	public function archive(Request $request, string $id): Response {
		$list = scope()->findOrFail('job_lists', $id);
		scope()->update('job_lists', $id, ['archived_at' => $list['archived_at'] ? null : Time::nowUtc()]);
		flash($list['archived_at'] ? 'List restored.' : 'List archived.');
		return redirect('/jobs');
	}

	/** Open jobs for a car or event, for their pages. */
	public static function openFor(string $column, string $id): array {
		if (!in_array($column, ['asset_id', 'event_id'], true)) {
			throw new HttpException(500);
		}
		return scope()->all(
			"SELECT l.id, l.title,
				" . \RaceWorks\Jobs::countsSql() . "
			 FROM job_lists l WHERE l.team_id = :team_id AND l.{$column} = :id AND l.is_template = 0 AND l.archived_at IS NULL
			 ORDER BY l.created_at",
			['id' => $id],
		);
	}
}
