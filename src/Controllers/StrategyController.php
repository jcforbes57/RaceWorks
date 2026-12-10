<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\Controllers\Strategy\PlanAccess;
use RaceWorks\FieldTiming;
use RaceWorks\FuelJugs;
use RaceWorks\LapLog;
use RaceWorks\PaceHistory;
use RaceWorks\PlannedNotes;
use RaceWorks\Lookup;
use RaceWorks\RunSheetSession;
use RaceWorks\RunSheetTires;
use RaceWorks\SheetPresence;
use RaceWorks\Stream;
use RaceWorks\Telemetry;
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
