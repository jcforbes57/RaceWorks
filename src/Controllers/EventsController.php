<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Dashboard;
use RaceWorks\Debrief;
use RaceWorks\Lookup;
use RaceWorks\Resources;
use RaceWorks\RunSheetNotes;
use RaceWorks\RunSheetSession;
use RaceWorks\SetupSheet;

/**
 * Event pages. Each tab is its own URL (/events/{id}/roster etc.) so tabs can
 * be bookmarked and the back button works.
 */
final class EventsController {
	/** The race report's drivers table: a driver with fewer laps than this (a few laps to close a race) is left out by default. */
	public const DRIVER_MIN_LAPS = 10;

	public function index(Request $request): string {
		$today = Time::local(Time::nowUtc(), tz(), 'Y-m-d');
		$rows = scope()->all(
			"SELECT e.*, t.name AS track_name, sr.short_name AS series_short, sr.name AS series_name,
				(SELECT COUNT(*) FROM event_entries x WHERE x.event_id = e.id) AS entry_count,
				(SELECT COUNT(*) FROM event_assignments x WHERE x.event_id = e.id) AS crew_count
			 FROM events e
			 LEFT JOIN tracks t ON t.id = e.track_id
			 LEFT JOIN series sr ON sr.id = e.series_id
			 WHERE e.team_id = :team_id
			 ORDER BY e.start_date DESC"
		);
		$upcoming = array_reverse(array_values(array_filter($rows, fn ($e) => $e['end_date'] >= $today)));
		$past = array_values(array_filter($rows, fn ($e) => $e['end_date'] < $today));
		return view('events/index', [
			'title' => 'Events',
			'nav' => 'events',
			'upcoming' => $upcoming,
			'past' => $past,
		]);
	}

	public function show(Request $request, string $id): string {
		$event = $this->load($id);
		$entries = scope()->all(
			'SELECT e.*, a.nickname, a.year, a.make, a.model
			 FROM event_entries e JOIN assets a ON a.id = e.asset_id
			 WHERE e.team_id = :team_id AND e.event_id = :event ORDER BY a.nickname',
			['event' => $id],
		);
		$counts = scope()->one(
			'SELECT
				(SELECT COUNT(*) FROM event_assignments WHERE team_id = :team_id AND event_id = :event) AS crew,
				(SELECT COUNT(*) FROM track_sessions WHERE team_id = :team_id AND event_id = :event) AS sessions,
				(SELECT COUNT(*) FROM strategy_plans WHERE team_id = :team_id AND event_id = :event) AS plans',
			['event' => $id],
		);
		return $this->page($event, 'overview', 'events/overview', [
			'entries' => $entries,
			'counts' => $counts,
			'openItems' => self::openItems($event),
			'jobLists' => JobsController::openFor('event_id', $id),
			'jobTemplates' => scope()->all('SELECT id, title FROM job_lists WHERE team_id = :team_id AND is_template = 1 ORDER BY title'),
		]);
	}

	public function roster(Request $request, string $id): string {
		$event = $this->load($id);
		$rows = scope()->all(
			'SELECT ea.*, p.first_name, p.last_name, p.nickname, p.phone, p.email, en.race_number, a.nickname AS car
			 FROM event_assignments ea
			 JOIN people p ON p.id = ea.person_id
			 LEFT JOIN event_entries en ON en.id = ea.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE ea.team_id = :team_id AND ea.event_id = :event
			 ORDER BY a.nickname IS NULL, a.nickname, ea.sort_order, p.first_name',
			['event' => $id],
		);
		$onRoster = array_column($rows, 'person_id');
		$available = array_values(array_filter(
			scope()->all("SELECT id, first_name, last_name, primary_role, is_driver FROM people WHERE team_id = :team_id AND is_active = 1 AND is_crew + is_driver > 0 ORDER BY first_name"),
			fn ($p) => !in_array($p['id'], $onRoster, true),
		));
		return $this->page($event, 'roster', 'events/roster', [
			'rows' => $rows,
			'available' => $available,
		]);
	}

	/** Add several people to the roster at once (checkbox list). */
	public function quickRoster(Request $request, string $id): Response {
		$event = $this->load($id);
		$ids = (array) $request->post('people', []);
		$added = 0;
		foreach ($ids as $personId) {
			$person = scope()->find('people', (string) $personId);
			if ($person === null) {
				continue;
			}
			$exists = scope()->value(
				'SELECT id FROM event_assignments WHERE team_id = :team_id AND event_id = :event AND person_id = :person',
				['event' => $event['id'], 'person' => $person['id']],
			);
			if ($exists) {
				continue;
			}
			scope()->insert('event_assignments', [
				'event_id' => $event['id'],
				'person_id' => $person['id'],
				'position' => $person['primary_role'],
				'is_driver' => $person['is_driver'],
				'sort_order' => $person['is_driver'] ? 90 : 10,
			]);
			$added++;
		}
		flash($added ? plural($added, 'person', 'people') . ' added to the roster.' : 'Nobody was added.');
		return redirect('/events/' . $event['id'] . '/roster');
	}

	/**
	 * The event's timeline, one block per day: what's on, and on each track session the run sheet of
	 * every car in it. Below, what the cars ran (mileage). Replaces the Sessions and Run sheets tabs.
	 */
	public function schedule(Request $request, string $id): string {
		$event = $this->load($id);
		$s = scope();
		$p = ['event' => $id];
		$zone = $event['zone'];
		// A run sheet whose session is behind its laps (never logged, or laps
		// added since) is caught up here. Unchanged sessions aren't rewritten.
		foreach ($s->all(
			'SELECT sp.* FROM strategy_plans sp WHERE sp.team_id = :team_id AND sp.event_id = :event
			 AND (sp.session_id IS NOT NULL OR EXISTS (SELECT 1 FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL))',
			$p,
		) as $plan) {
			RunSheetSession::syncTrackSession($s, $plan);
		}
		$items = $s->all(
			'SELECT si.*, en.race_number, a.nickname FROM schedule_items si
			 LEFT JOIN event_entries en ON en.id = si.entry_id LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE si.team_id = :team_id AND si.event_id = :event ORDER BY si.starts_at, si.title',
			$p,
		);
		// Run sheets by the session they're on; the rest are "not on the schedule".
		$sheets = [];
		$unlinked = [];
		foreach (Dashboard::plans($id, $zone, null, Time::nowUtc()) as $plan) {
			if ($plan['schedule_item_id']) {
				$sheets[$plan['schedule_item_id']][] = $plan;
			} else {
				$unlinked[] = $plan;
			}
		}
		$sessions = $s->all(
			'SELECT s.*, a.nickname, a.odometer_unit, l.name AS layout_name, l.length_km, ' . session_km_sql('s', 'l') . ' AS km,
				EXISTS (SELECT 1 FROM strategy_plans sp WHERE sp.session_id = s.id) AS from_sheet
			 FROM track_sessions s
			 JOIN assets a ON a.id = s.asset_id
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 WHERE s.team_id = :team_id AND s.event_id = :event
			 ORDER BY s.starts_at, a.nickname',
			$p,
		);
		$totals = [];
		foreach ($sessions as $r) {
			$totals[$r['asset_id']] ??= ['nickname' => $r['nickname'], 'odometer_unit' => $r['odometer_unit'], 'laps' => 0, 'km' => 0.0, 'sessions' => 0];
			$totals[$r['asset_id']]['laps'] += (int) $r['laps'];
			$totals[$r['asset_id']]['km'] += (float) $r['km'];
			$totals[$r['asset_id']]['sessions']++;
		}
		// The day blocks: the event's days, plus any day something is on outside them.
		$byDate = [];
		foreach ($items as $item) {
			$byDate[Time::local($item['starts_at'], $zone, 'Y-m-d')][] = ['at' => $item['starts_at'], 'item' => $item];
		}
		foreach ($sessions as $r) {
			if (!$r['from_sheet']) {
				$byDate[Time::local($r['starts_at'], $zone, 'Y-m-d')][] = ['at' => $r['starts_at'], 'byHand' => $r];
			}
		}
		$dates = array_keys(Lookup::eventDates($event) + $byDate);
		sort($dates);
		foreach ($byDate as &$rows) {
			usort($rows, fn ($a, $b) => strcmp($a['at'], $b['at']));
		}
		unset($rows);
		return $this->page($event, 'schedule', 'events/schedule', [
			'dates' => $dates,
			'byDate' => $byDate,
			'sheets' => $sheets,
			'unlinked' => $unlinked,
			'entries' => Lookup::entries($id),
			'days' => array_column($s->all('SELECT * FROM event_days WHERE team_id = :team_id AND event_id = :event', $p), null, 'day_date'),
			'sessions' => $sessions,
			'totals' => $totals,
			'hasEntries' => (bool) Lookup::eventAssets($id),
		]);
	}

	public function logistics(Request $request, string $id): string {
		$event = $this->load($id);
		$s = scope();
		$p = ['event' => $id];
		$lodgings = $s->all('SELECT * FROM lodgings WHERE team_id = :team_id AND event_id = :event ORDER BY check_in_at, name', $p);
		$guests = $s->all(
			'SELECT g.*, p.first_name, p.last_name FROM lodging_guests g JOIN people p ON p.id = g.person_id
			 JOIN lodgings l ON l.id = g.lodging_id
			 WHERE g.team_id = :team_id AND l.event_id = :event ORDER BY g.room, p.first_name',
			$p,
		);
		$guestsBy = [];
		foreach ($guests as $g) {
			$guestsBy[$g['lodging_id']][] = $g;
		}
		$meals = $s->all('SELECT * FROM meals WHERE team_id = :team_id AND event_id = :event', $p);
		$mealGrid = [];
		foreach ($meals as $m) {
			$mealGrid[$m['day_date']][$m['slot']] = $m;
		}
		return $this->page($event, 'logistics', 'events/logistics', [
			'links' => $s->all('SELECT * FROM event_links WHERE team_id = :team_id AND event_id = :event ORDER BY sort_order, label', $p),
			'travel' => $s->all('SELECT t.*, a.nickname FROM travel_legs t LEFT JOIN assets a ON a.id = t.asset_id WHERE t.team_id = :team_id AND t.event_id = :event ORDER BY t.depart_at IS NULL, t.depart_at, t.title', $p),
			'lodgings' => $lodgings,
			'guestsBy' => $guestsBy,
			'mealGrid' => $mealGrid,
			'dates' => Lookup::eventDates($event),
			'blocks' => DocController::blocks($event),
			'blockKeys' => Resources::blockKeys(),
		]);
	}

	/** Create TBD breakfast/lunch/dinner rows for every day that doesn't have them. */
	public function fillMeals(Request $request, string $id): Response {
		$event = $this->load($id);
		$existing = scope()->all('SELECT day_date, slot FROM meals WHERE team_id = :team_id AND event_id = :event', ['event' => $id]);
		$have = [];
		foreach ($existing as $m) {
			$have[$m['day_date'] . '|' . $m['slot']] = true;
		}
		$added = 0;
		foreach (array_keys(Lookup::eventDates($event)) as $date) {
			foreach (['breakfast', 'lunch', 'dinner'] as $slot) {
				if (!isset($have[$date . '|' . $slot])) {
					scope()->insert('meals', ['event_id' => $id, 'day_date' => $date, 'slot' => $slot, 'is_tbd' => 1], false);
					$added++;
				}
			}
		}
		if ($added) {
			// One log line for the batch instead of one per meal.
			scope()->audit('meals', $id, 'create', ['name' => "{$added} TBD meal slots"]);
		}
		flash($added ? "Added {$added} meal slots marked TBD." : 'Every day already has breakfast, lunch and dinner.');
		return redirect('/events/' . $id . '/logistics');
	}

	// ── Notes ───────────────────────────────────────────────────────────────

	/** Issues, suggestions and things learned, written during the event to review after. */
	public function notes(Request $request, string $id): string {
		$event = $this->load($id);
		// The run sheets' lap notes are notes too: caught up before they're listed.
		RunSheetNotes::sync(scope(), $id);
		$filter = $request->oneOf('show', ['open', 'reviewed', 'all'], 'all');
		$kind = $request->oneOf('kind', array_keys(Debrief::KINDS), '');
		$notes = array_values(array_filter((new Debrief(scope()))->notes($id), fn ($n) =>
			($filter === 'all' || ($filter === 'open') === ($n['reviewed_at'] === null)) && ($kind === '' || $n['kind'] === $kind)));
		return $this->page($event, 'notes', 'events/notes', [
			'notes' => $notes,
			'filter' => $filter,
			'kind' => $kind,
			'editId' => (string) $request->query('edit'),
			// A note started from a run sheet ("Add note" there) is about that session and car.
			'preset' => $this->notePreset($id, (string) $request->query('plan')),
		] + $this->noteChoices($id));
	}

	public function addNote(Request $request, string $id): Response {
		$this->load($id);
		$data = $this->noteInput($request, $id);
		if ($data['body'] === '') {
			flash('Write the note first.', 'error');
		} else {
			scope()->insert('event_notes', $data + ['event_id' => $id, 'created_by' => Auth::userId()]);
			flash('Note added.');
		}
		return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
	}

	public function saveNote(Request $request, string $id, string $noteId): Response {
		$note = $this->note($id, $noteId);
		if ($note['lap_id'] !== null) {
			// A lap's note: its text is the run sheet's; here it only gets a kind, which anyone who writes notes may set.
			$kind = $request->str('kind');
			scope()->update('event_notes', $note['id'], ['kind' => array_key_exists($kind, Debrief::KINDS) ? $kind : 'note']);
			flash('Note saved.');
			return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
		}
		$this->mayChange($note);
		$data = $this->noteInput($request, $id);
		if ($data['body'] === '') {
			flash('A note can\'t be empty: delete it instead.', 'error');
		} else {
			scope()->update('event_notes', $note['id'], $data);
			flash('Note saved.');
		}
		return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
	}

	/** Mark reviewed (or open again): anyone who can write notes. */
	public function reviewNote(Request $request, string $id, string $noteId): Response {
		$note = $this->note($id, $noteId);
		$open = $note['reviewed_at'] !== null;
		scope()->update('event_notes', $note['id'], $open ? ['reviewed_at' => null, 'reviewed_by' => null] : ['reviewed_at' => Time::nowUtc(), 'reviewed_by' => Auth::userId()]);
		return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
	}

	public function deleteNote(Request $request, string $id, string $noteId): Response {
		$note = $this->note($id, $noteId);
		if ($note['lap_id'] !== null) {
			// It would only come back from the lap: the note goes when it's cleared on the run sheet.
			flash('This note is from a lap of the run sheet: clear it there, or mark it reviewed here.', 'warn');
			return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
		}
		$this->mayChange($note);
		scope()->delete('event_notes', $note['id']);
		flash('Note deleted.');
		return redirect(safe_next($request->str('next'), '/events/' . $id . '/notes'));
	}

	private function note(string $eventId, string $noteId): array {
		$note = scope()->findOrFail('event_notes', $noteId);
		if ($note['event_id'] !== $eventId) {
			throw new HttpException(404, 'Not found');
		}
		return $note;
	}

	/** Its author, or anyone who can edit events, may change or delete a note. */
	private function mayChange(array $note): void {
		if ($note['created_by'] !== Auth::userId() && !can('core.edit')) {
			throw new HttpException(403, 'Only whoever wrote this note (or someone who can edit events) can change it.');
		}
	}

	private function noteInput(Request $request, string $eventId): array {
		$choices = $this->noteChoices($eventId);
		$kind = $request->str('kind');
		$asset = $request->str('asset_id');
		$plan = $request->str('plan_id');
		return [
			'kind' => array_key_exists($kind, Debrief::KINDS) ? $kind : 'note',
			'body' => mb_substr(trim($request->str('body')), 0, 10000),
			'asset_id' => isset($choices['cars'][$asset]) ? $asset : null,
			'plan_id' => isset($choices['sessions'][$plan]) ? $plan : null,
		];
	}

	/** The event's cars and sessions, for "about": [id => label]. */
	private function noteChoices(string $eventId): array {
		$cars = [];
		foreach (scope()->all(
			'SELECT a.id, a.nickname, en.race_number FROM event_entries en JOIN assets a ON a.id = en.asset_id AND a.team_id = en.team_id
			 WHERE en.team_id = :team_id AND en.event_id = :event ORDER BY en.race_number, a.nickname',
			['event' => $eventId],
		) as $c) {
			$cars[$c['id']] = ($c['race_number'] ? '#' . $c['race_number'] . ' ' : '') . $c['nickname'];
		}
		$sessions = [];
		foreach (scope()->all('SELECT id, name FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY race_start_at, name', ['event' => $eventId]) as $p) {
			$sessions[$p['id']] = $p['name'];
		}
		return ['cars' => $cars, 'sessions' => $sessions];
	}

	private function notePreset(string $eventId, string $planId): array {
		$plan = $planId !== '' ? scope()->find('strategy_plans', $planId) : null;
		if ($plan === null || $plan['event_id'] !== $eventId) {
			return ['plan_id' => '', 'asset_id' => ''];
		}
		$asset = $plan['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		return ['plan_id' => $plan['id'], 'asset_id' => (string) $asset];
	}

	// ── Debrief ─────────────────────────────────────────────────────────────

	/** One page to review the event: its notes, then every session summed up. */
	public function debrief(Request $request, string $id): string {
		$event = $this->load($id);
		RunSheetNotes::sync(scope(), $id);
		$d = new Debrief(scope());
		return $this->page($event, 'debrief', 'events/debrief', [
			'notes' => $d->notes($id),
			'sessions' => $d->sessions($id),
		] + $this->noteChoices($id));
	}

	/**
	 * The event's data report for one car: its sessions' logger imports end to
	 * end, laps counted through the weekend (docs/plan-session-reports.md).
	 */
	public function report(Request $request, string $id): string {
		$event = $this->load($id);
		$src = new \RaceWorks\Reports\Source(scope());
		$cars = $src->eventCars($id);
		$carId = (string) $request->query('car', '');
		$pick = $cars[$carId] ?? ($cars ? reset($cars) : null);
		$report = null;
		$layout = null;
		$layoutRow = null;
		$sessions = [];
		if ($pick !== null) {
			foreach ($pick['plans'] as $p) {
				$sessions[$p['id']] = $src->session($p);
			}
			$withData = array_values(array_filter($sessions, fn ($s) => $s !== null && $s['rows']));
			if ($withData) {
				[$layout, $layoutRow] = $src->layout($pick['car'], array_values(array_unique(array_merge(...array_column($withData, 'columns')))));
				$report = \RaceWorks\Reports\Builder::build($layout, $withData, true);
			}
		}
		return $this->page($event, 'report', 'reports/event', [
			'cars' => $cars,
			'pick' => $pick,
			'sessions' => $sessions,
			'report' => $report,
			'layout' => $layout,
			'layoutRow' => $layoutRow,
		]);
	}

	/**
	 * The race report: a Red Mist session's whole field, analysed (Reports\Race). ?s=event:session picks the
	 * session (newest first by default), ?class= the class (ours by default).
	 */
	public function race(Request $request, string $id): string {
		$event = $this->load($id);
		$src = new \RaceWorks\Reports\RaceSource(scope());
		$sessions = $src->sessions($event);
		$key = (string) $request->query('s', '');
		$pick = $sessions[$key] ?? ($sessions ? reset($sessions) : null);
		$race = null;
		$data = null;
		$ours = null;
		if ($pick !== null) {
			$data = $src->load($pick['event'], $pick['session']);
			if ($data['field'] !== null) {
				$numbers = array_column($data['field']['cars'], 'n');
				foreach ($src->ourNumbers($id) as $n) {
					if (in_array($n, array_map('strval', $numbers), true)) {
						$ours = $n;
						break;
					}
				}
				$class = trim((string) $request->query('class', ''));
				$race = \RaceWorks\Reports\Race::analyse($data['field']['cars'], $data['pits'], $ours, $class !== '' ? $class : null);
			}
		}
		return $this->page($event, 'race', 'reports/race', [
			'sessions' => $sessions,
			'pick' => $pick,
			'race' => $race,
			'ours' => $ours,
			'final' => $data['field']['final'] ?? null,
			'hasPits' => ($data['pits'] ?? null) !== null,
			// The drivers table shows those with at least this many laps (?laps=, 10 by default).
			'minLaps' => is_numeric($request->query('laps', '')) ? max(0, min(9999, (int) $request->query('laps'))) : self::DRIVER_MIN_LAPS,
		]);
	}

	/** Type (or clear) a session's class best, for sessions official timing didn't cover. */
	public function saveClassBest(Request $request, string $id, string $planId): Response {
		$plan = scope()->findOrFail('strategy_plans', $planId);
		if ($plan['event_id'] !== $id) {
			throw new HttpException(404, 'Not found');
		}
		$text = trim($request->str('class_best'));
		$ms = $text === '' ? null : Time::parseDuration($text);
		if ($text !== '' && ($ms === null || $ms < 1000)) {
			flash('Class best should look like 1:35.500.', 'error');
		} else {
			scope()->update('strategy_plans', $planId, ['class_best_ms' => $ms, 'class_best_by' => $ms === null ? null : (mb_substr(trim($request->str('class_best_by')), 0, 120) ?: null)]);
			flash($ms === null ? 'Typed class best cleared.' : 'Class best saved.');
		}
		return redirect('/events/' . $id . '/debrief#s-' . $planId);
	}

	/**
	 * Make sure there's an event_days row for each date of the event, so the
	 * schedule and food plan have a heading for every day.
	 */
	public static function ensureDays(string $eventId): void {
		$event = scope()->find('events', $eventId);
		if ($event === null) {
			return;
		}
		$have = scope()->column('SELECT day_date FROM event_days WHERE team_id = :team_id AND event_id = :event', ['event' => $eventId]);
		foreach (array_keys(Lookup::eventDates($event)) as $date) {
			if (!in_array($date, $have, true)) {
				scope()->insert('event_days', ['event_id' => $eventId, 'day_date' => $date, 'title' => ''], false);
			}
		}
	}

	/**
	 * Things still to sort out before the event: the app's version of the
	 * cyan "TBD" highlights in the team doc.
	 * @return array<int, array{text: string, href: string}>
	 */
	public static function openItems(array $event): array {
		$s = scope();
		$p = ['event' => $event['id']];
		$base = '/events/' . $event['id'];
		// Link straight to the edit form only for people who may use it.
		$editOr = fn (string $editHref, string $perm, string $fallback) => can($perm) ? $editHref : $fallback;
		$items = [];
		if (empty($event['track_id'])) {
			$items[] = ['text' => 'No track chosen', 'href' => $editOr($base . '/edit', 'core.edit', $base)];
		}
		$entries = (int) $s->value('SELECT COUNT(*) FROM event_entries WHERE team_id = :team_id AND event_id = :event', $p);
		if ($entries === 0) {
			$items[] = ['text' => 'No car entered', 'href' => $base];
		}
		$noNumber = (int) $s->value("SELECT COUNT(*) FROM event_entries WHERE team_id = :team_id AND event_id = :event AND (race_number IS NULL OR race_number = '')", $p);
		if ($noNumber > 0) {
			$items[] = ['text' => plural($noNumber, 'entry', 'entries') . ' without a race number', 'href' => $base];
		}
		$crew = (int) $s->value('SELECT COUNT(*) FROM event_assignments WHERE team_id = :team_id AND event_id = :event', $p);
		if ($crew === 0) {
			$items[] = ['text' => 'Roster is empty', 'href' => $base . '/roster'];
		}
		$noDuty = (int) $s->value("SELECT COUNT(*) FROM event_assignments WHERE team_id = :team_id AND event_id = :event AND (pit_duty IS NULL OR pit_duty = '')", $p);
		if ($noDuty > 0) {
			$items[] = ['text' => plural($noDuty, 'person', 'people') . ' without a pit duty', 'href' => $base . '/roster'];
		}
		foreach ($s->all('SELECT id, title FROM travel_legs WHERE team_id = :team_id AND event_id = :event AND is_tbd = 1', $p) as $leg) {
			$items[] = ['text' => 'Travel TBD: ' . $leg['title'], 'href' => $editOr('/travel/' . $leg['id'] . '/edit', 'logistics.edit', $base . '/logistics')];
		}
		$lodgings = $s->all('SELECT id, name, is_tbd FROM lodgings WHERE team_id = :team_id AND event_id = :event', $p);
		if (!$lodgings) {
			$items[] = ['text' => 'No lodging booked', 'href' => $base . '/logistics'];
		}
		foreach ($lodgings as $l) {
			if ($l['is_tbd']) {
				$items[] = ['text' => 'Lodging TBD: ' . $l['name'], 'href' => $editOr('/lodging/' . $l['id'] . '/edit', 'logistics.edit', $base . '/logistics')];
			}
		}
		$meals = (int) $s->value("SELECT COUNT(*) FROM meals WHERE team_id = :team_id AND event_id = :event AND (is_tbd = 1 OR description IS NULL OR description = '')", $p);
		if ($meals > 0) {
			$items[] = ['text' => plural($meals, 'meal') . ' TBD', 'href' => $base . '/logistics#food'];
		}
		return $items;
	}

	private function load(string $id): array {
		$event = scope()->findOrFail('events', $id);
		$event['track'] = $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		$event['layout'] = $event['layout_id'] ? scope()->find('track_layouts', $event['layout_id']) : null;
		$event['series'] = $event['series_id'] ? scope()->find('series', $event['series_id']) : null;
		$event['zone'] = $event['track']['timezone'] ?? tz();
		return $event;
	}

	/**
	 * GET /events/{id}/setups?car= — a car's setups at this event side by side, oldest on the left, each one's
	 * changes from the values before it highlighted.
	 */
	public function setups(Request $request, string $id): string {
		$event = $this->load($id);
		$cars = scope()->all(
			'SELECT a.id, a.nickname, COUNT(*) AS setups FROM setups s JOIN assets a ON a.id = s.asset_id
			 WHERE s.team_id = :team_id AND s.event_id = :event GROUP BY a.id, a.nickname ORDER BY a.nickname',
			['event' => $id],
		);
		$carIds = array_column($cars, 'id');
		$car = in_array($request->str('car'), $carIds, true) ? $request->str('car') : ($carIds[0] ?? null);
		$setups = $car === null ? [] : scope()->all(
			'SELECT s.*, t.definition, t.name AS template_name FROM setups s JOIN setup_templates t ON t.id = s.template_id
			 WHERE s.team_id = :team_id AND s.event_id = :event AND s.asset_id = :asset ORDER BY s.created_at, s.id',
			['event' => $id, 'asset' => $car],
		);
		// The newest setup's sheet leads; fields only older templates had are added after.
		$sheets = [];
		foreach (array_reverse($setups) as $s) {
			$sheets[$s['template_id']] ??= SetupSheet::parse($s['definition']);
		}
		$sections = SetupSheet::merge(array_values($sheets));
		$values = array_map(fn ($s) => SetupsController::values($s), $setups);
		return $this->page($event, 'setups', 'events/setups', [
			'cars' => $cars,
			'car' => $car,
			'setups' => $setups,
			'sections' => $sections,
			'values' => $values,
			'changed' => SetupSheet::changesAlong($sections, $values, array_column($setups, 'kind')),
		]);
	}

	private function page(array $event, string $tab, string $template, array $data): string {
		return view('events/page', [
			'title' => $event['name'],
			'nav' => 'events',
			'event' => $event,
			'tab' => $tab,
			'body' => partial($template, $data + ['event' => $event]),
		]);
	}
}
