<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Time;

/**
 * What the dashboard shows: one event in focus and where the team is with it.
 *
 *   planning  the event is still ahead: open items, planning lists, logistics
 *   track     the event is underway: today's run sheets, lists and schedule
 *   post      the last race is over (or the event just ended): post-race
 *             lists, the debrief and notes to review
 *
 * Lists take part through their "When used" setting (used_when on
 * checklists and job_lists, migration 058). A list with no setting is never
 * pulled onto the dashboard; it stays on the event and Jobs pages.
 *
 * phase() and raceFinished() are pure so the tests can drive them with
 * plain arrays; gather() does the reading.
 */
final class Dashboard {
	/** An ended event stays in focus this many days for its debrief. */
	public const POST_DAYS = 3;
	/** ...and up to this many while it still has unfinished post-race lists. */
	public const POST_DAYS_WITH_LISTS = 14;

	/** True once a run sheet's race is over: marked retired, or its clock has run out. */
	public static function raceFinished(array $plan, string $nowUtc): bool {
		if (!empty($plan['retired_at'])) {
			return true;
		}
		if (empty($plan['race_start_at']) || empty($plan['race_length_ms'])) {
			return false;
		}
		$endMs = Time::dbMs((string) $plan['race_start_at']) + (int) $plan['race_length_ms'];
		return $endMs <= Time::dbMs($nowUtc);
	}

	/**
	 * The phase of one event on a given local day. During the event it is
	 * "track" until the event's last race (the race run sheet that starts
	 * latest) is finished, then "post" for the rest of the weekend.
	 *
	 * @param array[] $plans the event's run sheets (mode, race_start_at, race_length_ms, retired_at)
	 */
	public static function phase(array $event, string $today, array $plans, string $nowUtc): string {
		if ($today < $event['start_date']) {
			return 'planning';
		}
		if ($today > $event['end_date']) {
			return 'post';
		}
		$races = array_filter($plans, fn ($p) => ($p['mode'] ?? 'race') === 'race' && !empty($p['race_start_at']));
		if ($races) {
			usort($races, fn ($a, $b) => strcmp($b['race_start_at'], $a['race_start_at']));
			if (self::raceFinished(reset($races), $nowUtc)) {
				return 'post';
			}
		}
		return 'track';
	}

	/**
	 * Everything the dashboard template needs for the signed-in user.
	 * 'focus' is null when there's no current, recent or upcoming event.
	 */
	public static function gather(string $today, string $nowUtc): array {
		$s = scope();
		$focus = self::focusEvent($today, $nowUtc);
		$personId = Auth::personId();
		$out = [
			'focus' => null,
			'phase' => null,
			'me' => null,
			'myJobs' => $personId ? self::myJobs($personId) : [],
			'hasPerson' => $personId !== null,
		];
		if ($focus === null) {
			return $out;
		}
		[$event, $phase] = $focus;
		$p = ['event' => $event['id']];
		$out['focus'] = $event;
		$out['phase'] = $phase;
		$out['zone'] = Lookup::eventZone($event);
		$out['me'] = $personId ? $s->one(
			'SELECT ea.position, ea.pit_duty, ea.is_driver, a.nickname AS car
			 FROM event_assignments ea
			 LEFT JOIN event_entries en ON en.id = ea.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE ea.team_id = :team_id AND ea.event_id = :event AND ea.person_id = :person',
			$p + ['person' => $personId],
		) : null;
		$out['lists'] = self::lists($event['id'], $phase);
		$out['templates'] = self::templates($event['id'], $phase);

		if ($phase === 'track') {
			$localDay = Time::local($nowUtc, $out['zone'], 'Y-m-d');
			$out['plans'] = self::plans($event['id'], $out['zone'], $localDay, $nowUtc);
			$out['schedule'] = array_values(array_filter(
				$s->all('SELECT starts_at, ends_at, title, location, is_highlight FROM schedule_items WHERE team_id = :team_id AND event_id = :event ORDER BY starts_at', $p),
				fn ($row) => Time::local($row['starts_at'], $out['zone'], 'Y-m-d') === $localDay,
			));
		} elseif ($phase === 'post') {
			$out['plans'] = self::plans($event['id'], $out['zone'], null, $nowUtc);
			RunSheetNotes::sync($s, $event['id']);   // lap notes count as notes to review
			$out['notesOpen'] = (int) $s->value('SELECT COUNT(*) FROM event_notes WHERE team_id = :team_id AND event_id = :event AND reviewed_at IS NULL', $p);
		} else {
			$out['openItems'] = \RaceWorks\Controllers\EventsController::openItems($event);
		}
		return $out;
	}

	/**
	 * The event that matters now, and its phase. In order: one that's
	 * underway; one that ended in the last few days (or a little longer
	 * while its post-race lists are unfinished); the next one coming up.
	 *
	 * @return array{0: array, 1: string}|null
	 */
	private static function focusEvent(string $today, string $nowUtc): ?array {
		$s = scope();
		$select = "SELECT e.*, t.name AS track_name FROM events e LEFT JOIN tracks t ON t.id = e.track_id
			WHERE e.team_id = :team_id AND e.status <> 'cancelled'";
		$plansOf = fn (string $id) => $s->all('SELECT mode, race_start_at, race_length_ms, retired_at FROM strategy_plans WHERE team_id = :team_id AND event_id = :event', ['event' => $id]);

		$now = $s->one($select . ' AND e.start_date <= :today AND e.end_date >= :today ORDER BY e.start_date DESC LIMIT 1', ['today' => $today]);
		if ($now) {
			return [$now, self::phase($now, $today, $plansOf($now['id']), $nowUtc)];
		}
		$since = date('Y-m-d', strtotime($today . ' -' . self::POST_DAYS_WITH_LISTS . ' days'));
		$ended = $s->one($select . ' AND e.end_date < :today AND e.end_date >= :since ORDER BY e.end_date DESC LIMIT 1', ['today' => $today, 'since' => $since]);
		if ($ended) {
			$recent = $ended['end_date'] >= date('Y-m-d', strtotime($today . ' -' . self::POST_DAYS . ' days'));
			$unfinished = array_filter(self::lists($ended['id'], 'post'), fn ($l) => $l['done'] < $l['total']);
			if ($recent || $unfinished) {
				return [$ended, 'post'];
			}
		}
		$next = $s->one($select . ' AND e.start_date > :today ORDER BY e.start_date LIMIT 1', ['today' => $today]);
		return $next ? [$next, 'planning'] : null;
	}

	/** The event's checklists and job lists for this phase, with progress. */
	private static function lists(string $eventId, string $phase): array {
		$s = scope();
		$p = ['event' => $eventId, 'phase' => $phase];
		$checklists = $s->all(
			"SELECT c.id, c.title, a.nickname AS car,
				(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id) AS total,
				(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.status IS NOT NULL) AS done
			 FROM checklists c
			 LEFT JOIN event_entries en ON en.id = c.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE c.team_id = :team_id AND c.event_id = :event AND c.is_template = 0
				AND c.archived_at IS NULL AND c.used_when = :phase
			 ORDER BY c.created_at",
			$p,
		);
		$jobLists = $s->all(
			"SELECT l.id, l.title, a.nickname AS car,
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id) AS total,
				(SELECT COUNT(*) FROM jobs j WHERE j.list_id = l.id AND j.status = 'done') AS done
			 FROM job_lists l
			 LEFT JOIN assets a ON a.id = l.asset_id
			 WHERE l.team_id = :team_id AND l.event_id = :event AND l.is_template = 0
				AND l.archived_at IS NULL AND l.used_when = :phase
			 ORDER BY l.created_at",
			$p,
		);
		$rows = [];
		foreach ($checklists as $c) {
			$rows[] = ['kind' => 'Checklist', 'href' => '/checklists/' . $c['id']] + self::counts($c);
		}
		foreach ($jobLists as $l) {
			$rows[] = ['kind' => 'Job list', 'href' => '/job-lists/' . $l['id']] + self::counts($l);
		}
		return $rows;
	}

	private static function counts(array $row): array {
		return ['title' => $row['title'], 'car' => $row['car'], 'total' => (int) $row['total'], 'done' => (int) $row['done']];
	}

	/**
	 * Templates marked for this phase, to start for the event in one click.
	 * 'started' counts the event's open lists already made from a checklist
	 * template (job lists don't keep a link to their template).
	 */
	private static function templates(string $eventId, string $phase): array {
		$s = scope();
		$rows = [];
		foreach ($s->all(
			'SELECT c.id, c.title,
				(SELECT COUNT(*) FROM checklists x WHERE x.template_id = c.id AND x.event_id = :event AND x.archived_at IS NULL) AS started
			 FROM checklists c
			 WHERE c.team_id = :team_id AND c.is_template = 1 AND c.archived_at IS NULL AND c.used_when = :phase
			 ORDER BY c.title',
			['event' => $eventId, 'phase' => $phase],
		) as $t) {
			$rows[] = ['kind' => 'checklist', 'id' => $t['id'], 'title' => $t['title'], 'started' => (int) $t['started']];
		}
		foreach ($s->all(
			'SELECT id, title FROM job_lists WHERE team_id = :team_id AND is_template = 1 AND archived_at IS NULL AND used_when = :phase ORDER BY title',
			['phase' => $phase],
		) as $t) {
			$rows[] = ['kind' => 'jobs', 'id' => $t['id'], 'title' => $t['title'], 'started' => 0];
		}
		return $rows;
	}

	/**
	 * The event's run sheets with a status word (also the event's Schedule tab). With $day, only sheets
	 * whose race starts that local day (or have no start time yet).
	 */
	public static function plans(string $eventId, string $zone, ?string $day, string $nowUtc): array {
		$rows = scope()->all(
			'SELECT sp.id, sp.name, sp.mode, sp.race_start_at, sp.race_length_ms, sp.retired_at, sp.entry_id, sp.schedule_item_id, a.nickname AS car, en.race_number,
				(SELECT COUNT(*) FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL) AS lap_rows
			 FROM strategy_plans sp
			 LEFT JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE sp.team_id = :team_id AND sp.event_id = :event
			 ORDER BY sp.race_start_at IS NULL, sp.race_start_at, sp.name',
			['event' => $eventId],
		);
		$out = [];
		foreach ($rows as $r) {
			if ($day !== null && $r['race_start_at'] && Time::local($r['race_start_at'], $zone, 'Y-m-d') !== $day) {
				continue;
			}
			if ($r['retired_at']) {
				$r['state'] = 'Retired';
			} elseif (self::raceFinished($r, $nowUtc)) {
				$r['state'] = 'Finished';
			} elseif ($r['race_start_at'] && $r['race_start_at'] <= $nowUtc) {
				$r['state'] = 'Running';
			} else {
				$r['state'] = $r['race_start_at'] ? Time::local($r['race_start_at'], $zone, 'g:i A') : 'No start time';
			}
			$out[] = $r;
		}
		return $out;
	}

	/** Jobs assigned to this person that aren't done, on lists still in use. */
	private static function myJobs(string $personId): array {
		return scope()->all(
			"SELECT j.id, j.title, j.status, j.due_date, l.id AS list_id, l.title AS list_title
			 FROM jobs j JOIN job_lists l ON l.id = j.list_id
			 WHERE l.team_id = :team_id AND j.assignee_person_id = :person AND j.status <> 'done'
				AND l.is_template = 0 AND l.archived_at IS NULL
			 ORDER BY j.due_date IS NULL, j.due_date, l.title, j.sort_order
			 LIMIT 15",
			['person' => $personId],
		);
	}
}
