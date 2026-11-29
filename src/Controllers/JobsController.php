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
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id) AS total,
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id AND j.status = 'done') AS done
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
				"SELECT j.*, l.title AS list_title FROM jobs j JOIN job_lists l ON l.id = j.list_id
				 WHERE j.team_id = :team_id AND j.assignee_person_id = :person AND j.status <> 'done' AND l.is_template = 0 AND l.archived_at IS NULL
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
			 ORDER BY j.status = 'done', j.sort_order, j.created_at",
			['list' => $id],
		);
		$event = $list['event_id'] ? scope()->find('events', $list['event_id']) : null;
		$asset = $list['asset_id'] ? scope()->find('assets', $list['asset_id']) : null;
		$people = $event ? (Lookup::eventPeople($event['id']) ?: Lookup::people()) : Lookup::people();
		return view('jobs/show', [
			'title' => $list['title'],
			'nav' => 'jobs',
			'list' => $list,
			'jobs' => $jobs,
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
		$order = (int) scope()->value('SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list', ['list' => $id]);
		foreach ($titles as $title) {
			$order += 10;
			scope()->insert('jobs', [
				'list_id' => $list['id'],
				'title' => mb_substr($title, 0, 200),
				'assignee_person_id' => $assignee !== '' ? $assignee : null,
				'sort_order' => $order,
			]);
		}
		if (!$titles) {
			flash('Type a job first.', 'warn');
		}
		return redirect('/job-lists/' . $id);
	}

	/** Tick or untick a job. */
	public function toggle(Request $request, string $id): Response {
		$job = scope()->findOrFail('jobs', $id);
		$done = $job['status'] !== 'done';
		scope()->update('jobs', $id, [
			'status' => $done ? 'done' : 'todo',
			'done_at' => $done ? Time::nowUtc() : null,
			'done_by' => $done ? Auth::userId() : null,
		]);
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
		$newId = scope()->transaction(function ($s) use ($source, $event, $asset, $title) {
			$newId = $s->insert('job_lists', [
				'title' => mb_substr($title, 0, 160),
				'event_id' => $event['id'] ?? null,
				'asset_id' => $asset['id'] ?? null,
				'is_template' => 0,
				'notes' => $source['notes'],
			]);
			$jobs = $s->all('SELECT * FROM jobs WHERE team_id = :team_id AND list_id = :list ORDER BY sort_order', ['list' => $source['id']]);
			foreach ($jobs as $job) {
				$s->insert('jobs', [
					'list_id' => $newId,
					'title' => $job['title'],
					'details' => $job['details'],
					'assignee_person_id' => $job['assignee_person_id'],
					'sort_order' => $job['sort_order'],
				], false);
			}
			return $newId;
		});
		flash('List created from ' . $source['title'] . '.');
		return redirect('/job-lists/' . $newId);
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
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id) AS total,
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id AND j.status = 'done') AS done
			 FROM job_lists l WHERE l.team_id = :team_id AND l.{$column} = :id AND l.is_template = 0 AND l.archived_at IS NULL
			 ORDER BY l.created_at",
			['id' => $id],
		);
	}
}
