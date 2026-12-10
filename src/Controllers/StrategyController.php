<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Controllers\Strategy\PlanAccess;
use RaceWorks\FieldTiming;
use RaceWorks\FuelCommands;
use RaceWorks\FuelJugs;
use RaceWorks\LapLog;
use RaceWorks\PaceHistory;
use RaceWorks\PlannedNotes;
use RaceWorks\Lookup;
use RaceWorks\RunSheetDefaults;
use RaceWorks\RunSheetSession;
use RaceWorks\RunSheetTires;
use RaceWorks\SheetPresence;
use RaceWorks\Stream;
use RaceWorks\Telemetry;
use RaceWorks\Timing;
use RaceWorks\TimingWriter;

/**
 * Run sheets: the live lap log, in practice, qualifying or race mode.
 * URLs and code call them strategy plans.
 *
 * Everyone with strategy.edit types at once. Every editable record (a lap,
 * the plan's fields, a run's readings, a planned note, a driver's rates)
 * carries edit_rev; a save sends the values it started from, and the server
 * merges field by field (src/Concurrency.php): changes to different fields
 * all land, and two different values for one field come back as a conflict
 * the browser asks about. Each tab says who is on the sheet and where they
 * are typing with its poll (src/SheetPresence.php); official laps come from
 * one elected writer (src/TimingWriter.php).
 *
 * Everyone polls /state every few seconds. Each save bumps the plan's revision
 * number, so a poll that finds the same revision returns almost nothing.
 *
 * Laps carry ids made in the browser (UUIDv7). Saving the same lap twice
 * updates the same row, which is what makes the offline outbox in
 * strategy.js safe: anything not confirmed is simply sent again.
 */
final class StrategyController {
	use PlanAccess;

	/** Every strategy plan, grouped by event, upcoming events first. */
	public function index(Request $request): string {
		$today = Time::local(Time::nowUtc(), tz(), 'Y-m-d');
		$events = scope()->all(
			"SELECT e.id, e.name, e.start_date, e.end_date, e.fueling, t.name AS track_name
			 FROM events e LEFT JOIN tracks t ON t.id = e.track_id
			 WHERE e.team_id = :team_id AND e.status <> 'cancelled'
			 ORDER BY e.end_date < :today, CASE WHEN e.end_date >= :today THEN e.start_date END, e.start_date DESC",
			['today' => $today],
		);
		$plans = [];
		foreach (scope()->all(
			'SELECT sp.id, sp.event_id, sp.name, sp.mode, sp.race_start_at, sp.race_length_ms, en.race_number, a.nickname,
				(SELECT COUNT(*) FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL) AS lap_rows
			 FROM strategy_plans sp
			 LEFT JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE sp.team_id = :team_id ORDER BY sp.race_start_at, sp.name'
		) as $p) {
			$plans[$p['event_id']][] = $p;
		}
		return view('strategy/index', [
			'title' => 'Run Sheets',
			'nav' => 'strategy',
			'events' => $events,
			'plans' => $plans,
			'today' => $today,
		]);
	}

	/**
	 * Whether opening a run sheet lands on the control screen: a race sheet reached by its plain address. Practice and
	 * qualifying keep the long page, and any query string (the long page's own links, ?view=sheet) keeps it too.
	 */
	public static function landsOnScreen(string $mode, array $query): bool {
		return $mode === 'race' && $query === [];
	}

	public function show(Request $request, string $id): Response|string {
		$data = $this->sheetView($id);
		if (self::landsOnScreen((string) ($data['plan']['mode'] ?? 'race'), $request->allQuery())) {
			return redirect('/strategy/' . $id . '/screen');
		}
		return view('strategy/show', $data);
	}

	/**
	 * The control screen: the run sheet's panels as dockable windows
	 * (public/js/screen.js). The same panels and boot as the long page, with
	 * every panel shown (the dock decides what is open) and this person's
	 * saved screen layout.
	 */
	public function screen(Request $request, string $id): string {
		$data = $this->sheetView($id);
		$data['title'] = $data['plan']['name'] . ' · Control screen';
		// The site's top bar and footer give way to the screen's own bar (public/css/screen.css).
		$data['bodyClass'] = 'screen-page';
		$data['boot']['layout'] = ['preset' => 'dense'];
		$data['boot']['screen'] = Auth::userId() !== null ? \RaceWorks\UserPrefs::get(db(), Auth::userId(), \RaceWorks\UserPrefs::SHEET_SCREEN) : null;
		return view('strategy/screen', $data);
	}

	/** What the run sheet's pages draw from: the plan, its event and car, the field's boot and the sheet's boot JSON. */
	private function sheetView(string $id): array {
		$plan = $this->plan($id);
		$telemetry = (new Telemetry(scope()))->statusForPlan($plan);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$entry = $plan['entry_id'] ? scope()->one(
			'SELECT en.*, a.nickname FROM event_entries en JOIN assets a ON a.id = en.asset_id WHERE en.id = :id AND en.team_id = :team_id',
			['id' => $plan['entry_id']],
		) : null;
		return [
			'title' => $plan['name'] . ' · Run sheet',
			'nav' => 'strategy',
			'wide' => true,
			'bodyClass' => 'run-sheet',
			'head' => partial('strategy/_scripts', ['part' => 'head']),
			'plan' => $plan,
			'event' => $event,
			'entry' => $entry,
			// The field from live timing (public/js/field-timing.js).
			'fieldTiming' => FieldTiming::boot($event, $plan, $entry['race_number'] ?? null,
				(int) $plan['pit_lane_ms'] + max((int) $plan['min_stop_ms'], (int) round((float) $plan['full_fill_seconds'] * 1000)),
				can('strategy.edit') && !empty($entry['race_number']) ? '/strategy/' . $plan['id'] . '/timing' : null),
			'zone' => Lookup::eventZone($event),
			'telemetry' => $telemetry,
			'stream' => Stream::forPlan(scope(), $plan),
			'rateRows' => scope()->all(
				'SELECT ea.id, ea.fuel_green_l, ea.fuel_caution_l, ea.fuel_save_l, p.first_name, p.last_name, p.nickname
				 FROM event_assignments ea JOIN people p ON p.id = ea.person_id
				 WHERE ea.team_id = :team_id AND ea.event_id = :event AND ea.is_driver = 1 ORDER BY ea.sort_order, p.first_name',
				['event' => $event['id']],
			),
			'boot' => [
				'planId' => $plan['id'],
				'me' => Auth::userId(),
				'canEdit' => can('strategy.edit'),
				// The Fuel card's Jugs / Rig switch changes the event, so it needs the right to edit events.
				'canFueling' => can('core.edit') && can('strategy.edit'),
				'eventName' => $event['name'],
				'eventId' => $event['id'],
				// This person's saved run-sheet layout (null: the default), for public/js/sheet-layout.js.
				'layout' => Auth::userId() !== null ? \RaceWorks\UserPrefs::get(db(), Auth::userId(), \RaceWorks\UserPrefs::SHEET_LAYOUT) : null,
				// Which Tire pressures sections this person has opened or folded (public/js/sheet-layout.js).
				'folds' => Auth::userId() !== null ? \RaceWorks\UserPrefs::get(db(), Auth::userId(), \RaceWorks\UserPrefs::SHEET_FOLDS) : null,
				// Where the sheet's inputs are edited, for windows that link to them (null: this person cannot edit them).
				'links' => ['plan' => can('strategy.edit') ? url('/plans/' . $plan['id'] . '/edit') : null,
					'car' => $entry && can('core.edit') ? url('/garage/' . $entry['asset_id'] . '/edit') : null,
					'event' => can('core.edit') ? url('/events/' . $event['id'] . '/edit') : null,
					'pitStops' => url('/strategy/' . $plan['id'] . '/pit-stops.json')],
				'revision' => (int) $plan['revision'],
				'plan' => $this->planPayload($plan),
				'laps' => (new LapLog())->laps($plan['id']),
				'plannedNotes' => (object) PlannedNotes::forPlan(scope(), $plan['id']),
				'runs' => $this->runs($plan['id']),
				'nowMs' => self::nowMs(),
				'canRuns' => can('strategy.edit') || can('garage.edit'),
				'telemetry' => $telemetry,
				'zone' => Lookup::eventZone($event),
				'drivers' => $this->drivers($event['id']),
				'fueling' => $event['fueling'],
				'tires' => RunSheetTires::inventory(scope()),
				// Earlier sheets of this car and track, for drivers short of green laps here (strategy-model.js historyPace).
				'paceHistory' => PaceHistory::forPlan(scope(), $plan),
				// The previous session's suggested baseline for this car.
				'baselineFrom' => RunSheetTires::previousBaseline(scope(), $plan),
				'units' => [
					'weight' => weight_unit(),
					'kgPerUnit' => weight_unit() === 'lb' ? Units::KG_PER_LB : 1,
					'pressure' => pressure_unit(),
					'kpaPerUnit' => Units::KPA_PER[pressure_unit()] ?? 1,
					'temp' => temp_unit(),
					'fuel' => fuel_unit(),
					'litresPerUnit' => fuel_unit() === 'gal' ? Units::LITRES_PER_GALLON : 1,
					'distance' => distance_unit(),
					'kmPerUnit' => distance_unit() === 'mi' ? Units::KM_PER_MILE : 1,
				],
			],
		];
	}

	/**
	 * Polled by every open sheet. Returns laps only when the revision moved.
	 * Every poll also says who is on the sheet (presence) and who posts
	 * official laps (writer). The tab sends its client id; while typing in a
	 * window, editing=<window>[:<record>]; with a live timing feed, feed=1.
	 */
	public function state(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$client = self::clientId($request->query('client'));
		$me = Auth::userId();
		if ($client !== null && $me !== null) {
			SheetPresence::seen(scope(), $plan['id'], $client, $me, can('strategy.edit') ? SheetPresence::parseEditing($request->query('editing')) : null);
		}
		$payload = [
			'revision' => (int) $plan['revision'],
			'nowMs' => self::nowMs(),
			'presence' => SheetPresence::forPlan(scope(), $plan['id'], $me),
			'writer' => TimingWriter::poll(scope(), $plan, $client, $me, can('strategy.edit') && (string) $request->query('feed', '') === '1'),
			'telemetry' => (new Telemetry(scope()))->statusForPlan($plan),
			// The car's stream (null when it has none): the Stream light and its popover.
			'stream' => Stream::forPlan(scope(), $plan),
		];
		if ((int) $request->query('rev', -1) !== (int) $plan['revision']) {
			// A sheet showing live logger columns says how far it has them,
			// and for which columns, so only newer laps are sent.
			$after = (string) $request->query('logger_cols', '') === implode("\n", json_decode((string) ($plan['data_columns'] ?? ''), true) ?: [])
				? (int) $request->query('logger_after', 0) : 0;
			$payload['plan'] = $this->planPayload($plan, $after);
			$payload['laps'] = (new LapLog())->laps($plan['id']);
			$payload['planned_notes'] = (object) PlannedNotes::forPlan(scope(), $plan['id']);
			$payload['runs'] = $this->runs($plan['id']);
		}
		return Response::json($payload);
	}

	/**
	 * Save a batch of new or changed laps from a browser's outbox. Each lap is
	 * merged on its own (LapLog::storeLaps): a lap that clashes with someone else's
	 * change comes back in `conflicts` and is not written; the rest land.
	 */
	public function saveLaps(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$incoming = $request->json()['laps'] ?? null;
		if (!is_array($incoming) || count($incoming) > 500) {
			return Response::json(['error' => 'Send laps as a list (at most 500 at a time).'], 400);
		}
		$people = array_flip(scope()->column('SELECT id FROM people WHERE team_id = :team_id'));
		$saved = [];
		$rejected = [];
		$absorbed = [];
		$conflicts = [];
		$mergedInto = [];

		scope()->transaction(function ($s) use ($incoming, $plan, $people, &$saved, &$rejected, &$absorbed, &$conflicts, &$mergedInto) {
			(new LapLog())->storeLaps($s, $plan, $incoming, $people, $saved, $rejected, $absorbed, $conflicts, $mergedInto);
		});
		SheetPresence::saved(scope(), $plan['id'], self::clientId($request->json()['client'] ?? null));
		RunSheetTires::rebuild(scope(), $plan['id']);
		RunSheetTires::syncInstalled(scope(), $plan['id']);
		FuelJugs::ensureStops(scope(), $plan['id']);
		RunSheetSession::syncTrackSession(scope(), $plan);
		// The summary came worked out with these laps in: kept when they all landed and nothing else changed the sheet.
		if (!$conflicts && ($request->json()['summary_rev'] ?? null) === (int) $plan['revision']) {
			$this->saveSummary($plan['id'], $request->json()['summary'] ?? null, (int) $plan['revision'] + 1);
		}
		$revision = \RaceWorks\Plans::revision(scope(), $plan['id']);
		return Response::json([
			'ok' => true,
			'revision' => $revision,
			'saved' => $saved,
			'rejected' => array_values(array_filter($rejected)),
			'absorbed' => $absorbed,
			// A new lap typed on a lap number someone else's row already had: merged into that row (mine => theirs).
			'merged_into' => (object) $mergedInto,
			'conflicts' => $conflicts,
			'planned_notes' => (object) PlannedNotes::forPlan(scope(), $plan['id']),
			// The saved rows as stored now, with anything telemetry filled.
			'laps' => array_values(array_filter((new LapLog())->laps($plan['id']), fn ($l) => in_array($l['id'], $saved, true))),
		]);
	}

	/** Set or clear the note on a lap that has no row yet: {seq, note}, or merge it into the row that arrived in place of `replaces`. */
	public function savePlannedNote(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		$seq = $body['seq'] ?? null;
		$note = $body['note'] ?? null;
		$replaces = $body['replaces'] ?? null;
		if (!is_int($seq) || $seq < 1 || $seq > 5000 || ($note !== null && !is_string($note)) || ($replaces !== null && !is_string($replaces))) {
			return Response::json(['error' => 'Send a lap number and a note.'], 400);
		}
		// base.note: the note as the page showed it.
		$base = Concurrency::base($body);
		$baseNote = $base['note'] ?? null;
		try {
			$where = PlannedNotes::set(scope(), $plan['id'], $seq, $note, $replaces, $base !== null && array_key_exists('note', $base) && ($baseNote === null || is_string($baseNote)), is_string($baseNote) ? $baseNote : null);
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		SheetPresence::saved(scope(), $plan['id'], self::clientId($body['client'] ?? null));
		$this->bumpPlan($plan['id']);
		return Response::json([
			'ok' => true,
			// 'row': the lap's row appeared first and took the text as part of its notes.
			'appended' => $where === 'row',
			'revision' => \RaceWorks\Plans::revision(scope(), $plan['id']),
			'planned_notes' => (object) PlannedNotes::forPlan(scope(), $plan['id']),
		]);
	}

	/**
	 * Switch filling the lap log from telemetry on or off. Turning it on
	 * starts from now: laps that ended earlier are left out, and the first
	 * telemetry lap goes to the row after the last one in the log.
	 */
	public function telemetry(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($settled = $this->fillSettled($request, $plan, 'telemetry_fill', 'Telemetry fill')) !== null) {
			return $settled;
		}
		if (self::fillParam($request)) {
			$base = (int) scope()->value(
				'SELECT COALESCE(MAX(seq), 0) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL',
				['plan' => $id],
			);
			scope()->update('strategy_plans', $id, [
				'telemetry_fill' => 1,
				'telemetry_from_at' => Telemetry::nowDt(),
				'telemetry_seq_base' => $base,
			]);
			$message = 'Telemetry fill is on: each lap the car completes from now fills the next row of the lap log.';
		} else {
			scope()->update('strategy_plans', $id, ['telemetry_fill' => 0]);
			$message = 'Telemetry fill is off.';
		}
		$this->bumpPlan($id);
		return $this->fillReply($request, $id, $message);
	}

	/**
	 * "Refuelled now" and "Undo last refuel": store the command for the sheet's
	 * car, for the podium-tap bridge to apply (FuelCommands). Anyone with
	 * strategy.edit may press them, whoever is in control of the lap log: they
	 * change the car's fuel counters, not the log. client_id, the browser's id
	 * for the press, makes a resent press the same command.
	 */
	public function fuelCommand(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$assetId = $plan['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		$kind = (string) ($request->json()['kind'] ?? '');
		$clientId = $request->json()['client_id'] ?? null;
		if ($assetId === null) {
			return Response::json(['error' => 'Choose the car for this run sheet first.'], 422);
		}
		// seen: the newest command the page showed (a page that sends none presses as before). The car's row is
		// locked across the check and the press (as FuelCommands::press locks it), so two presses at once serialise
		// and the second sees the first.
		$json = $request->json();
		try {
			$press = scope()->transaction(function () use ($assetId, $kind, $clientId, $json) {
				scope()->one('SELECT id FROM assets WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $assetId]);
				$clash = array_key_exists('seen', $json) ? $this->pressClash($assetId, $kind, is_string($clientId) ? $clientId : null, $json['seen']) : null;
				if ($clash !== null) {
					throw new ConflictException([$clash]);
				}
				return FuelCommands::press(scope(), $assetId, $kind, Auth::userId(), is_string($clientId) ? $clientId : null);
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 422);
		}
		return Response::json([
			'ok' => true,
			// A resend that found the command its client id already made: the page says when, and what became of it.
			'existing' => $press['existing'],
			'status' => $press['status'],
			'created_ms' => $press['created_at'] === null ? null : Telemetry::dtToMs($press['created_at']),
			'message' => $kind === 'undo' ? 'Undo sent to the bridge.' : 'Refuelled now sent to the bridge.',
			'telemetry' => (new Telemetry(scope()))->statusForPlan($plan),
		]);
	}

	/** Two people pressing for the same stop: a press of this kind made within this long, that the presser hadn't seen, asks first. */
	private const PRESS_CLASH_S = 120;

	/**
	 * Someone else pressed the same button for the car moments ago, and this page hadn't shown it ($seen: the id
	 * of the newest command it had shown, or null). Pressing again would refuel or undo twice: a conflict, unless
	 * this is a resend of a press already stored (its client id). "Use mine" sends seen = that command.
	 */
	private function pressClash(string $assetId, string $kind, ?string $clientId, mixed $seen): ?array {
		if ($clientId !== null && scope()->value('SELECT 1 FROM fuel_commands WHERE team_id = :team_id AND client_id = :c', ['c' => $clientId])) {
			return null;
		}
		$recent = scope()->one(
			'SELECT id, kind, created_by, created_at FROM fuel_commands WHERE team_id = :team_id AND asset_id = :a AND kind = :k
			 AND created_at >= UTC_TIMESTAMP(3) - INTERVAL ' . self::PRESS_CLASH_S . ' SECOND ORDER BY created_at DESC LIMIT 1',
			['a' => $assetId, 'k' => $kind],
		);
		if ($recent === null || $recent['id'] === $seen) {
			return null;
		}
		$label = $kind === 'undo' ? 'Undo last refuel' : 'Refuelled now';
		return Concurrency::conflict(['type' => 'fuel_command', 'id' => $recent['id'], 'label' => $label], 'edit',
			[['path' => 'press', 'base' => null, 'mine' => 'press', 'theirs' => 'pressed']], ['press' => $label],
			['edited_by' => $recent['created_by'], 'edited_at' => $recent['created_at'], 'edit_rev' => 0], ['id' => $recent['id'], 'kind' => $recent['kind']]);
	}

	/**
	 * A Red Mist access token for this sheet's live timing:
	 * {token, expires_utc}, or {token: null} when none can be had (no
	 * credentials, or Red Mist refused), and the page reads anonymously.
	 * Read-only and not cached by the browser; anyone who can see the sheet.
	 */
	public function redmistToken(Request $request, string $id): Response {
		$this->plan($id);
		return Response::json(\RaceWorks\RedMistToken::get() ?? ['token' => null, 'expires_utc' => null]);
	}

	/**
	 * Our car's pit stops from Red Mist's pit report for the session the sheet was timed in:
	 * {stops: [{lap, endLap, inMs, outMs, durationMs}], live, fetched_at}, or 404 when the sheet has no car
	 * number, no Red Mist lap, or Red Mist has no report. The window reads it for each stop's total time.
	 */
	public function pitStops(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$car = $plan['entry_id'] ? scope()->one('SELECT asset_id, race_number FROM event_entries WHERE team_id = :team_id AND id = :e', ['e' => $plan['entry_id']]) : null;
		// The session the sheet was set to, under the key its laps are kept (an alias maps to it); else the one most of its laps came from.
		$key = (string) ($plan['timing_session'] ?? '');
		if ($key !== '' && $car) {
			$alias = scope()->one('SELECT session_key FROM timing_session_aliases WHERE team_id = :team_id AND asset_id = :a AND alias_key = :k', ['a' => $car['asset_id'], 'k' => $key]);
			$key = $alias ? (string) $alias['session_key'] : $key;
		}
		if (\RaceWorks\RedMistPitStops::idsOf($key) === null) {
			$laps = scope()->one(
				"SELECT tl.session_key FROM strategy_laps sl JOIN timing_laps tl ON tl.id = sl.timing_lap_id
				 WHERE sl.team_id = :team_id AND sl.plan_id = :p AND sl.deleted_at IS NULL AND tl.source = 'redmist'
				 GROUP BY tl.session_key ORDER BY COUNT(*) DESC LIMIT 1",
				['p' => $plan['id']],
			);
			$key = $laps ? (string) $laps['session_key'] : '';
		}
		$ids = \RaceWorks\RedMistPitStops::idsOf($key);
		$number = $car ? trim((string) $car['race_number']) : '';
		$got = $ids !== null && $number !== '' ? \RaceWorks\RedMistPitStops::report($ids[0], $ids[1]) : null;
		if ($got === null) {
			return Response::json(['error' => 'No Red Mist pit report for this sheet'], 404);
		}
		return Response::json([
			'stops' => \RaceWorks\RedMistPitStops::stopsOf($got['report'], $number),
			'live' => ($got['report']['sessionStillLive'] ?? false) === true,
			'fetched_at' => $got['fetched_at'] * 1000,
		]);
	}

	/**
	 * Official laps for this sheet's car, sent by the page's live timing
	 * (field-timing.js, Red Mist or Race Monitor): {session: {key, name}, car, sent_ms, laps:
	 * [{lap, lap_ms, total_ms, crossed_ms}]}. crossed_ms is on the browser's
	 * clock; sent_ms (the browser's clock when sent) puts it on the server's.
	 * Only the elected writer's posts are taken (TimingWriter); client is the
	 * tab's id. A lap is kept once per car.
	 */
	public function timing(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		// One writer posts official laps (TimingWriter): the bridge, or the tab holding the lease.
		if (($writer = TimingWriter::refuse(scope(), $plan, self::clientId($body['client'] ?? null))) !== null) {
			return Response::json(['error' => 'not_writer', 'writer' => $writer], 409);
		}
		$entry = $plan['entry_id'] ? scope()->one('SELECT asset_id, race_number FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		$car = trim((string) ($body['car'] ?? ''));
		if ($entry === null || $entry['asset_id'] === null || $car === '' || (string) $entry['race_number'] !== $car) {
			return Response::json(['error' => 'This run sheet\'s car has another number (or none).'], 422);
		}
		$key = mb_substr(trim((string) ($body['session']['key'] ?? '')), 0, 80);
		$laps = $body['laps'] ?? null;
		if ($key === '' || !is_array($laps)) {
			return Response::json(['error' => 'Send the session and its laps.'], 400);
		}
		// The browser's clock against ours (network delay included: well under the matching window).
		$skew = is_numeric($body['sent_ms'] ?? null) ? self::nowMs() - (int) $body['sent_ms'] : 0;
		$laps = array_map(fn ($l) => is_array($l) && is_numeric($l['crossed_ms'] ?? null) ? ['crossed_ms' => (int) $l['crossed_ms'] + $skew] + $l : null, $laps);
		$name = mb_substr(trim((string) ($body['session']['name'] ?? '')), 0, 120) ?: null;
		$timing = new Timing(scope());
		$result = $timing->record($plan, $entry['asset_id'], $car, $key, $name, $laps);
		$key = $result['session'];
		$timing->classBest($key, $name, $body['class_best'] ?? null);
		Timing::noteSession(scope(), $plan, $key, is_array($body['class_best'] ?? null) ? (string) ($body['class_best']['class'] ?? '') : null);
		return Response::json(['ok' => true] + $result + ['revision' => \RaceWorks\Plans::revision(scope(), $id)]);
	}

	/**
	 * Switch filling the lap log from official timing on or off. Like
	 * telemetry fill it starts from now, after the last row in the log, and
	 * takes laps from the first timing session that fills it.
	 */
	public function timingFill(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($settled = $this->fillSettled($request, $plan, 'timing_fill', 'Live timing')) !== null) {
			return $settled;
		}
		if (self::fillParam($request)) {
			scope()->update('strategy_plans', $id, [
				'timing_fill' => 1,
				// A minute back: a lap that crossed just before the click still counts.
				'timing_from_at' => Telemetry::dt((int) floor(microtime(true) * 1000) - 60000),
				'timing_seq_base' => (int) scope()->value('SELECT COALESCE(MAX(seq), 0) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $id]),
				'timing_session' => null,
			]);
			$message = 'Live timing is on: each lap Race Monitor gives the car from now on goes on the lap log. Telemetry fills a lap only when timing has none; typed times only when neither has one.';
		} else {
			scope()->update('strategy_plans', $id, ['timing_fill' => 0]);
			$message = 'Live timing is off: this run sheet stops reading Race Monitor, on every screen.';
		}
		$this->bumpPlan($id);
		return $this->fillReply($request, $id, $message);
	}

	/**
	 * A fill switch already at the setting asked for (someone else switched it first, and this page hadn't
	 * seen it yet): nothing to do, so a fill already running keeps where it started. Null: go ahead.
	 */
	private function fillSettled(Request $request, array $plan, string $column, string $label): ?Response {
		$on = self::fillParam($request) ? 1 : 0;
		if ((int) $plan[$column] === $on) {
			return $this->fillReply($request, $plan['id'], $label . ($on ? ' is already on.' : ' is already off.'));
		}
		scope()->update('strategy_plans', $plan['id'], Concurrency::stamp($plan, [$column]), false);
		return null;
	}

	/** The fill switch's new setting, from a form ("fill" = 1) or the run sheet's lights (JSON). */
	private static function fillParam(Request $request): bool {
		$value = $request->wantsJson() ? ($request->json()['fill'] ?? null) : $request->str('fill');
		return $value === true || $value === 1 || $value === '1';
	}

	/**
	 * After a fill switch: the run sheet's lights get JSON (the plan, so every
	 * light and the lap log redraw at once); a plain form gets a redirect and
	 * the message as a flash.
	 */
	private function fillReply(Request $request, string $id, string $message, bool $refused = false): Response {
		if ($request->wantsJson()) {
			if ($refused) {
				return Response::json(['error' => $message], 409);
			}
			$plan = $this->plan($id);
			return Response::json([
				'ok' => true,
				'message' => $message,
				'revision' => (int) $plan['revision'],
				'plan' => $this->planPayload($plan),
				'telemetry' => (new Telemetry(scope()))->statusForPlan($plan),
			]);
		}
		flash($message, $refused ? 'error' : 'ok');
		return redirect('/strategy/' . $id);
	}

	/**
	 * Sync the run sheet's track session now. Laps keep it in sync on their
	 * own; no page links here, and a POST to it syncs and redirects.
	 */
	public function logSession(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$laps = RunSheetSession::syncTrackSession(scope(), $plan);
		if ($laps === null) {
			flash('Choose the car for this run sheet first (Settings).', 'error');
		} else {
			flash("Session updated: {$laps} laps (pace laps included).");
		}
		return redirect('/strategy/' . $id);
	}

	/**
	 * Best lap and measured fuel per lap as the run sheet page worked them
	 * out (its Stats table), kept for the car's history and for estimating
	 * fuel at tracks the car hasn't run. Written without a change-log line:
	 * it's a figure derived from laps that are already logged.
	 */
	/**
	 * A sheet sends its summary when the stored one is out of date, with rev:
	 * the sheet revision it was worked out from. It is kept only while that is
	 * still the plan's revision, so a page that hasn't seen the latest laps
	 * never writes old figures (kept: false).
	 */
	public function summary(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$rev = $request->json()['rev'] ?? null;
		return Response::json(['ok' => true, 'kept' => is_int($rev) && $this->saveSummary($plan['id'], $request->json()['summary'] ?? null, $rev)]);
	}

	/** Store a summary worked out at sheet revision $rev, if the plan is still at it. */
	private function saveSummary(string $planId, mixed $summary, int $rev): bool {
		if (!is_array($summary)) {
			return false;
		}
		$int = fn ($v, int $max) => is_numeric($v) && $v > 0 && $v < $max ? (int) round((float) $v) : null;
		$fuel = is_numeric($summary['fuel_per_lap_l'] ?? null) && $summary['fuel_per_lap_l'] > 0 && $summary['fuel_per_lap_l'] < 100
			? round((float) $summary['fuel_per_lap_l'], 4) : null;
		$fuelLaps = $int($summary['fuel_laps'] ?? null, 100000);
		return scope()->execute(
			'UPDATE strategy_plans SET summary_best_ms = :best, summary_avg_green_ms = :avg, summary_fuel_per_lap_l = :fuel, summary_fuel_laps = :laps, summary_rev = :rev
			 WHERE id = :id AND team_id = :team_id AND revision = :rev',
			['id' => $planId, 'rev' => $rev, 'best' => $int($summary['best_ms'] ?? null, 3_600_000), 'avg' => $int($summary['avg_green_ms'] ?? null, 3_600_000),
				'fuel' => $fuelLaps ? $fuel : null, 'laps' => $fuel !== null ? $fuelLaps : null],
		) > 0 || (int) scope()->value('SELECT summary_rev FROM strategy_plans WHERE id = :id AND team_id = :team_id', ['id' => $planId]) === $rev;
	}

	/**
	 * The forecast for the run sheet header: at green (before the session)
	 * or now (during and after), with any rain spells from then to the end of
	 * the session. Ready to show, in the team's units.
	 */
	public function weather(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$track = $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		if (!$track) {
			return Response::json(['unavailable' => 'Set the event\'s track for a forecast.']);
		}
		$fc = \RaceWorks\Weather::forTrack(scope(), $track);
		if (!$fc) {
			return Response::json(['unavailable' => trim((string) $track['city']) === '' ? 'Add the track\'s city (or its coordinates) for a forecast.' : 'Forecast unavailable right now.']);
		}
		$zone = $track['timezone'] ?: tz();
		$now = time();
		$start = $plan['race_start_at'] ? strtotime($plan['race_start_at'] . ' UTC') : null;
		$end = $start ? $start + intdiv((int) $plan['race_length_ms'], 1000) : $now + 3 * 3600;
		$at = $start && $start > $now ? $start : $now;
		$h = \RaceWorks\Weather::hour($fc, $at);
		if (!$h) {
			$from = $start ? $start - \RaceWorks\Weather::DAYS_AHEAD * 86400 : null;
			return Response::json(['unavailable' => $from ? 'Forecast from ' . Time::local(gmdate('Y-m-d H:i:s', $from), $zone, 'M j') . '.' : 'No forecast for this time.']);
		}
		$local = fn (int $ts, string $f) => Time::local(gmdate('Y-m-d H:i:s', $ts), $zone, $f);
		$spells = array_map(fn ($sp) => $local($sp['from'], 'g:i A') . ' – ' . $local($sp['to'], 'g:i A'),
			array_slice(\RaceWorks\Weather::spells($fc, max($now, $start ?? $now), max($end, $at + 3600)), 0, 2));
		return Response::json([
			'when' => $at === $now ? 'Now' : 'At green ' . $local($at, 'D g:i A'),
			'icon' => asset('img/weather/' . $h['icon'] . '.svg'),
			'label' => $h['label'],
			'temp' => temperature($h['temp_c']) . '°' . temp_unit(),
			'rain_pct' => $h['rain_pct'],
			'wind' => \RaceWorks\Weather::compass($h['wind_deg']) . ' ' . \RaceWorks\Weather::wind($h['wind_kmh']),
			'wind_deg' => $h['wind_deg'],
			'gust' => $h['gust_kmh'] !== null && $h['gust_kmh'] > $h['wind_kmh'] + 10 ? \RaceWorks\Weather::wind($h['gust_kmh']) : null,
			'rain' => $spells,
			'track' => $track['name'],
		]);
	}

	/**
	 * Race-control messages for this run sheet's day, from the series'
	 * public sheet: newest first, with ours marked (any car the team has in
	 * the event) and our cars' warnings and penalties summed up.
	 */
	public function raceControl(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$track = $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		$zone = $track['timezone'] ?? tz();
		// The session's day at the track (else today, within the event).
		$day = $plan['race_start_at'] ? Time::local($plan['race_start_at'], $zone, 'Y-m-d') : Time::local(Time::nowUtc(), $zone, 'Y-m-d');
		if (!$plan['race_start_at'] && ($day < $event['start_date'] || $day > $event['end_date'])) {
			$day = $event['start_date'];
		}
		$src = \RaceWorks\RaceControl::source(scope(), $event, $day);
		if (isset($src['error'])) {
			return Response::json(['unavailable' => $src['error'], 'manage' => url('/events/' . $event['id'] . '/edit')]);
		}
		$read = \RaceWorks\RaceControl::rows($src['sheet'], $src['gid']);
		if (!$read['ok']) {
			return Response::json(['unavailable' => 'Couldn\'t read the race control sheet. Check it\'s shared as "anyone with the link can view".']);
		}
		$ours = array_values(array_filter(array_map('strval', scope()->column(
			'SELECT race_number FROM event_entries WHERE team_id = :team_id AND event_id = :event AND race_number IS NOT NULL', ['event' => $event['id']],
		))));
		$rows = array_reverse($read['rows']);
		$summary = [];
		foreach ($rows as &$r) {
			$r['ours'] = (bool) array_intersect($r['cars'], $ours);
			foreach (array_intersect($r['cars'], $ours) as $car) {
				$summary[$car] ??= ['car' => $car, 'warnings' => 0, 'penalties' => [], 'latest' => null];
				if ($r['kind'] === 'warning') {
					$summary[$car]['warnings']++;
				} elseif ($r['kind'] === 'penalty') {
					$summary[$car]['penalties'][] = ['time' => $r['time'], 'note' => $r['note'], 'action' => $r['penalty'], 'penalty' => $r['penalty'], 'corner' => $r['corner'], 'cars' => $r['cars'], 'kind' => $r['kind']];
				}
				$summary[$car]['latest'] ??= $r;   // newest first
			}
		}
		unset($r);
		return Response::json([
			'tab' => $src['tab'],
			'auto' => $src['auto'],
			'link' => 'https://docs.google.com/spreadsheets/d/' . $src['sheet'] . '/edit#gid=' . $src['gid'],
			'manage' => url('/events/' . $event['id'] . '/edit'),
			'day' => date('l', strtotime($day)),
			'fetched' => $read['fetched_at'] ? Time::local(gmdate('Y-m-d H:i:s', $read['fetched_at']), $zone, 'g:i:s A') : null,
			'stale' => $read['stale'],
			'ours' => $ours,
			'summary' => array_values($summary),
			'rows' => array_slice($rows, 0, 400),
		]);
	}

	/** Raw lap log as CSV (the sheet page can also download the calculated columns). */
	public function export(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$names = [];
		foreach (scope()->all('SELECT id, first_name, last_name, nickname FROM people WHERE team_id = :team_id') as $p) {
			$names[$p['id']] = $p['nickname'] ?: person_name($p);
		}
		$out = fopen('php://temp', 'r+');
		// Each source's own time for the lap, and how official timing and
		// telemetry compare (lap time difference, clock offset at the line).
		$official = [];
		foreach (scope()->all(
			'SELECT tl.id, tl.lap_no, tl.lap_ms, tl.crossed_at, tl.telemetry_lap_ms, tl.lap_delta_ms, tl.clock_offset_ms
			 FROM timing_laps tl JOIN strategy_laps sl ON sl.timing_lap_id = tl.id AND sl.team_id = tl.team_id
			 WHERE tl.team_id = :team_id AND sl.plan_id = :plan',
			['plan' => $id],
		) as $t) {
			$official[$t['id']] = $t;
		}
		$telemetryMs = [];
		foreach (scope()->all(
			'SELECT t.id, t.lap_ms FROM telemetry_laps t JOIN strategy_laps sl ON sl.telemetry_lap_id = t.id AND sl.team_id = t.team_id WHERE t.team_id = :team_id AND sl.plan_id = :plan',
			['plan' => $id],
		) as $t) {
			$telemetryMs[$t['id']] = $t['lap_ms'];
		}
		fputcsv($out, ['seq', 'flag', 'driver', 'lap_time', 'lap_ms', 'lap_source', 'official_lap', 'official_ms', 'official_crossed_utc', 'telemetry_ms', 'telemetry_minus_official_ms', 'clock_offset_ms',
			'pit', 'full_tank', 'fuel_in_car_l', 'fuel_added_l', 'seconds_plugged', 'dash_fuel_used_l', 'notes']);
		foreach ((new LapLog())->laps($id) as $l) {
			$o = $official[$l['timing_lap_id']] ?? null;
			$tMs = $telemetryMs[$l['telemetry_lap_id']] ?? $o['telemetry_lap_ms'] ?? null;
			fputcsv($out, [
				$l['seq'], $l['flag'], $names[$l['driver_person_id']] ?? '', Time::duration($l['lap_ms']), $l['lap_ms'], $l['lap_source'],
				$o['lap_no'] ?? '', $o['lap_ms'] ?? '', $o['crossed_at'] ?? '', $tMs, $o === null || $tMs === null ? '' : (int) $tMs - (int) $o['lap_ms'], $o['clock_offset_ms'] ?? '',
				$l['is_pit'] ? 'yes' : '', $l['full_tank'] ? 'yes' : '', $l['fuel_in_car_l'], $l['fuel_added_l'], $l['seconds_plugged'], $l['dash_fuel_used_l'], $l['notes'],
			]);
		}
		rewind($out);
		return Response::download((string) stream_get_contents($out), $plan['name'] . '-laps.csv');
	}

	/**
	 * Switch the event's fueling between the rig and jugs from a sheet. The mode belongs to the event (Edit event shows
	 * the same field), so every sheet at the event changes: their revisions move and each picks it up on its next poll.
	 */
	public function setFueling(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$mode = (string) ($request->json()['fueling'] ?? '');
		if (!in_array($mode, ['rig', 'jugs'], true)) {
			return Response::json(['error' => 'fueling must be rig or jugs'], 422);
		}
		$base = Concurrency::base($request->json());
		try {
			scope()->transaction(function () use ($plan, $base, $mode) {
				$event = Concurrency::lock(scope(), 'events', $plan['event_id']) ?? throw new \RaceWorks\Core\HttpException(404, 'Not found');
				$m = $base !== null && array_key_exists('fueling', $base) ? Concurrency::merge($event, $base, ['fueling' => $mode], ['fueling']) : null;
				if ($m !== null && $m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'event', 'id' => $event['id'], 'label' => 'Fueling'], 'edit',
						$m['conflicts'], ['fueling' => 'Jugs or rig'], null, ['fueling' => $event['fueling']])]);
				}
				scope()->update('events', $plan['event_id'], ['fueling' => $mode]);   // audited with the before and after
				scope()->execute('UPDATE strategy_plans SET revision = revision + 1 WHERE team_id = :team_id AND event_id = :event', ['event' => $plan['event_id']]);
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh)]);
	}

	/**
	 * Save the driver fuel table (strategy page → "Driver fuel rates").
	 * Rates live on the driver's roster entry, so every plan at the event uses them.
	 */
	public function saveDrivers(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$unit = fuel_unit();
		$rates = function (array $values) use ($unit): array {
			$data = [];
			foreach (['green', 'caution', 'save'] as $k) {
				if (!array_key_exists($k, $values)) {
					continue;
				}
				$raw = str_replace(',', '.', trim((string) $values[$k]));
				$data['fuel_' . $k . '_l'] = (is_numeric($raw) && (float) $raw > 0 && (float) $raw < 50)
					? round((float) Units::toLitres((float) $raw, $unit), 3)
					: null;
			}
			return $data;
		};
		$bases = (array) $request->post('rate_base', []);
		$clashed = [];
		foreach ((array) $request->post('rate', []) as $assignmentId => $values) {
			if (!is_array($values)) {
				continue;
			}
			// The rates the page showed (rate_base): someone else's change since is kept, and a clash is not saved.
			$clash = scope()->transaction(function () use ($assignmentId, $values, $bases, $rates, $plan): ?string {
				$assignment = Concurrency::lock(scope(), 'event_assignments', (string) $assignmentId);
				if ($assignment === null || $assignment['event_id'] !== $plan['event_id']) {
					return null;
				}
				$data = $rates($values + ['green' => '', 'caution' => '', 'save' => '']);
				$base = is_array($bases[$assignmentId] ?? null) ? $rates($bases[$assignmentId]) : null;
				if ($base !== null) {
					$m = Concurrency::merge($assignment, $base, $data, array_keys($data));
					if ($m['conflicts']) {
						$who = $assignment['edited_by'] ? db()->value('SELECT name FROM users WHERE id = :id', ['id' => $assignment['edited_by']]) : null;
						$name = scope()->value('SELECT COALESCE(NULLIF(nickname, \'\'), first_name) FROM people WHERE id = :id AND team_id = :team_id', ['id' => $assignment['person_id']]);
						return $name . ($who ? ' (changed by ' . $who . ')' : '');
					}
					$data = array_intersect_key($m['merged'], array_flip($m['changed']));
				}
				if ($data) {
					scope()->update('event_assignments', $assignment['id'], $data + Concurrency::stamp($assignment, Concurrency::changedPaths(array_intersect_key($assignment, $data), $data)));
				}
				return null;
			});
			if ($clash !== null) {
				$clashed[] = $clash;
			}
		}
		\RaceWorks\Plans::touchEvent(scope(), $plan['event_id']);
		if ($clashed) {
			flash('Not saved for ' . implode(', ', $clashed) . ': their rates changed since this page opened. Check them and save again.', 'error');
		} else {
			flash('Driver fuel rates saved. Every plan at this event uses them.');
		}
		return redirect('/strategy/' . $id . '#driver-rates');
	}

	/**
	 * The fuel plan fields typed on the sheet (Fuel plan panel): litres, or
	 * laps for intended_laps. Saves only these, so the panel never touches
	 * the rest of the settings.
	 */
	public function saveFuelPlan(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		$clean = function (array $src) use ($plan): array {
			$data = [];
			foreach (['start_fuel_l' => 500, 'transit_fuel_l' => 100, 'pumpout_l' => 500, 'dash_start_l' => 500, 'dash_end_l' => 500, 'fuel_per_lap_l' => 50] as $key => $max) {
				if (!array_key_exists($key, $src)) {
					continue;
				}
				$v = $src[$key];
				$data[$key] = ($v === null || $v === '') ? null : (is_numeric($v) && (float) $v >= 0 && (float) $v <= $max ? round((float) $v, 3) : ($plan[$key] ?? null));
			}
			if (array_key_exists('intended_laps', $src)) {
				$v = $src['intended_laps'];
				$data['intended_laps'] = is_numeric($v) && (int) $v >= 0 && (int) $v <= 2000 ? (int) $v : null;
			}
			return $data;
		};
		$data = $clean($body);
		if (array_key_exists('fuel_per_lap_l', $data) && $data['fuel_per_lap_l'] === null) {
			unset($data['fuel_per_lap_l']);   // required on the plan
		}
		$base = Concurrency::base($body);
		try {
			$this->savePlanFields($id, $data, $base === null ? null : $clean($base), self::FUEL_PLAN_LABELS);
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		SheetPresence::saved(scope(), $id, self::clientId($body['client'] ?? null));
		$warning = null;
		foreach (['start' => 'odo_start', 'end' => 'odo_end'] as $which => $key) {
			if (array_key_exists($key, $body)) {
				$warning = $this->saveOdometer($plan, $which, $body[$key]) ?? $warning;
			}
		}
		// Always one step, even with nothing changed: the sheet adopts a
		// revision exactly one past its own, so any other change (a telemetry
		// lap) still shows up as a gap it fetches.
		\RaceWorks\Plans::touch(scope(), $id);
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh), 'warning' => $warning]);
	}

	private const FUEL_PLAN_LABELS = ['start_fuel_l' => 'Start fuel', 'transit_fuel_l' => 'Transit fuel', 'pumpout_l' => 'Pumped out',
		'dash_start_l' => 'Dash at start', 'dash_end_l' => 'Dash at end', 'fuel_per_lap_l' => 'Fuel per lap', 'intended_laps' => 'Intended laps'];

	/**
	 * Save some of the plan's fields from a window, merged with what is stored against the values the window
	 * started from ($base; null from a page that sends none: its values are written as they are). Only the
	 * fields this person changed are written; a field someone else changed to another value throws
	 * ConflictException and nothing is written. Returns the fields written.
	 *
	 * @param array<string, mixed> $data
	 * @param array<string, string> $labels
	 */
	private function savePlanFields(string $id, array $data, ?array $base, array $labels): array {
		return scope()->transaction(function () use ($id, $data, $base, $labels): array {
			$stored = Concurrency::lock(scope(), 'strategy_plans', $id);
			$apply = $data;
			if ($base !== null) {
				$m = Concurrency::merge($stored, $base, $data, array_keys($data));
				if ($m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'plan', 'id' => $id, 'label' => (string) $stored['name']], 'edit',
						$m['conflicts'], $labels, $stored, $this->planPayload($stored))]);
				}
				$apply = array_intersect_key($m['merged'], array_flip($m['changed']));
			}
			if ($apply) {
				scope()->update('strategy_plans', $id, $apply);
				scope()->update('strategy_plans', $id, Concurrency::stamp($stored, Concurrency::changedPaths(array_intersect_key($stored, $apply), $apply)), false);
			}
			return $apply;
		});
	}

	/**
	 * "Mark car retired" (the sheet's menu): {lap} marks the car retired on
	 * that race lap, now; {lap: null} puts it back in the race. Race sheets
	 * only; a lap past the last one run is taken as the last one (race laps:
	 * pace rows don't count, as on the sheet). Audited as a plan update;
	 * every sheet picks it up with the next revision.
	 */
	public function saveRetired(Request $request, string $id): Response {
		$plan = $this->plan($id);
		if (($plan['mode'] ?? 'race') !== 'race') {
			return Response::json(['error' => 'Only a race sheet has a retired car.'], 400);
		}
		$body = $request->json();
		if (!array_key_exists('lap', $body)) {
			return Response::json(['error' => 'Send the lap the car retired on, or null.'], 400);
		}
		$lap = $body['lap'];
		if ($lap !== null && (!is_int($lap) || $lap < 0 || $lap > 5000)) {
			return Response::json(['error' => 'The lap is a whole number from 0 to 5000.'], 400);
		}
		if ($lap !== null) {
			$run = (int) scope()->value("SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL AND COALESCE(flag, 'G') <> 'P'", ['p' => $id]);
			$lap = min($lap, $run);
		}
		$base = Concurrency::base($body);
		try {
			$done = $this->savePlanFields($id, ['retired_lap' => $lap], $base === null || !array_key_exists('retired_lap', $base) ? null : ['retired_lap' => $base['retired_lap']], ['retired_lap' => 'Retired on lap']);
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		if ($done) {
			scope()->update('strategy_plans', $id, ['retired_at' => $lap === null ? null : Time::nowUtc()], false);
		}
		$this->bumpPlan($id);
		$fresh = $this->plan($id);
		return Response::json(['ok' => true, 'revision' => (int) $fresh['revision'], 'plan' => $this->planPayload($fresh)]);
	}

	/**
	 * Odometer at the start or end of this run sheet's session, typed in the
	 * car's unit: a reading just before the session starts, or at its
	 * planned end. Blank clears it.
	 */
	private function saveOdometer(array $plan, string $which, mixed $value): ?string {
		$asset = $this->planAsset($plan);
		if (!$asset) {
			return 'Choose the car for this run sheet (Settings) to record its odometer.';
		}
		$km = is_numeric($value) && (float) $value >= 0 ? (float) Units::toKm((float) $value, \RaceWorks\Odometer::unit($asset)) : null;
		$sessionStart = $plan['session_id'] ? scope()->value('SELECT starts_at FROM track_sessions WHERE team_id = :team_id AND id = :id', ['id' => $plan['session_id']]) : null;
		$start = strtotime(($sessionStart ?? $plan['race_start_at'] ?? Time::nowUtc()) . ' UTC');
		$at = $which === 'start' ? $start - 1 : $start + max(1, intdiv((int) $plan['race_length_ms'], 1000));
		return \RaceWorks\Odometer::save(scope(), $asset['id'], gmdate('Y-m-d H:i:s', $at), $km, ['plan_id' => $plan['id'], 'which' => $which], 'run_sheet');
	}

	/** The tires the sheet starts on (Tires panel). */
	public function saveTires(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$body = $request->json();
		$tires = RunSheetTires::clean(scope(), $body['set_id'] ?? null, $body['tires'] ?? null);
		$base = Concurrency::base($body);
		// base.start_tires: the starting tires as the page showed them.
		$base = $base !== null && array_key_exists('start_tires', $base) ? $base : null;
		$shown = is_array($base['start_tires'] ?? null) ? $base['start_tires'] : [];
		$was = $base === null ? null : RunSheetTires::clean(scope(), $shown['set_id'] ?? null, $shown['tires'] ?? null);
		try {
			scope()->transaction(function () use ($id, $tires, $base, $was) {
				$stored = Concurrency::lock(scope(), 'strategy_plans', $id);
				$now = $stored['start_tires'] ? json_decode((string) $stored['start_tires'], true) : null;
				$m = $base === null ? null : Concurrency::merge(['start_tires' => $now], ['start_tires' => $was ?: null], ['start_tires' => $tires ?: null], ['start_tires']);
				if ($m !== null && $m['conflicts']) {
					throw new ConflictException([Concurrency::conflict(['type' => 'plan', 'id' => $id, 'label' => (string) $stored['name']], 'edit',
						$m['conflicts'], ['start_tires' => 'Starting tires'], $stored, $this->planPayload($stored))]);
				}
				if ($m === null || $m['changed']) {
					scope()->update('strategy_plans', $id, ['start_tires' => $tires ? json_encode($tires) : null]);
					scope()->update('strategy_plans', $id, Concurrency::stamp($stored, ['start_tires']), false);
				}
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		\RaceWorks\Plans::touch(scope(), $id);
		RunSheetTires::rebuild(scope(), $id);
		RunSheetTires::syncInstalled(scope(), $id);
		$revision = \RaceWorks\Plans::revision(scope(), $id);
		return Response::json(['ok' => true, 'revision' => $revision, 'plan' => $this->planPayload($this->plan($id))]);
	}

	/** Drivers to offer: the event's roster drivers first, then other drivers. */
	private function drivers(string $eventId): array {
		$rows = scope()->all(
			'SELECT p.id, p.first_name, p.last_name, p.nickname,
				MAX(CASE WHEN ea.is_driver = 1 THEN 1 ELSE 0 END) AS on_roster,
				MAX(CASE WHEN ea.is_driver = 1 THEN ea.id END) AS assignment_id
			 FROM people p
			 LEFT JOIN event_assignments ea ON ea.person_id = p.id AND ea.event_id = :event
			 WHERE p.team_id = :team_id AND p.is_active = 1 AND (p.is_driver = 1 OR ea.is_driver = 1)
			 GROUP BY p.id, p.first_name, p.last_name, p.nickname
			 ORDER BY on_roster DESC, p.first_name',
			['event' => $eventId],
		);
		return array_map(fn ($p) => [
			'id' => $p['id'],
			'name' => $p['nickname'] ?: $p['first_name'],
			'full' => person_name($p),
			'roster' => (bool) $p['on_roster'],
			// The key of this driver's boxes in the driver fuel rates form.
			'rates_key' => $p['assignment_id'],
		], $rows);
	}
}
