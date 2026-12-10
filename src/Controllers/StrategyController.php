<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\Uuid;
use RaceWorks\Concurrency;
use RaceWorks\ConflictException;
use RaceWorks\FuelCommands;
use RaceWorks\FuelJugs;
use RaceWorks\LapDriver;
use RaceWorks\PaceHistory;
use RaceWorks\PlannedNotes;
use RaceWorks\Lookup;
use RaceWorks\RunSheetDefaults;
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
	private const FLAGS = ['P', 'G', 'Y', 'GY', 'YG', 'R', 'B'];

	private const MODES = ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'];

	// ── Logger data ─────────────────────────────────────────────────────────

	/** The import page: upload, pick the session block, pick the columns to show. */
	public function logger(Request $request, string $id): Response|string {
		$plan = $this->plan($id);
		$row = scope()->one('SELECT * FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		$error = null;
		if ($request->isPost()) {
			require_can('strategy.edit');
			$file = $request->file('csv');
			if ($file !== null) {
				$text = ($file['error'] ?? 1) === UPLOAD_ERR_OK && $file['size'] <= 4_000_000 ? (string) file_get_contents($file['tmp_name']) : '';
				if (!mb_check_encoding($text, 'UTF-8')) {
					$text = mb_convert_encoding($text, 'UTF-8', 'Windows-1252');
				}
				$parsed = \RaceWorks\LoggerImport::parse($text);
				if (!$parsed['columns'] || !$parsed['blocks']) {
					$error = 'No laps found. Export lap statistics as CSV: one row per lap, a lap number column, one column per channel.';
				} else {
					$data = [
						'source_name' => mb_substr((string) ($file['name'] ?? 'logger.csv'), 0, 160),
						'columns_json' => json_encode(['columns' => $parsed['columns'], 'block' => count($parsed['blocks']) - 1, 'lap_column' => $parsed['lapColumn']], JSON_UNESCAPED_UNICODE),
						'rows_json' => json_encode($parsed['blocks'], JSON_UNESCAPED_UNICODE),
					];
					if ($row) {
						scope()->update('strategy_logger', $row['id'], $data);
					} else {
						scope()->insert('strategy_logger', $data + ['plan_id' => $id]);
					}
					$this->bumpPlan($id);
					flash(count($parsed['blocks']) > 1 ? 'Imported. The file has ' . count($parsed['blocks']) . ' sessions: check the right one is chosen.' : 'Imported.');
					return redirect('/strategy/' . $id . '/logger');
				}
			} elseif (!$row) {
				// Live from telemetry: pick from the session's channels.
				$show = array_values(array_intersect((array) $request->post('show', []), Telemetry::liveColumns(scope(), $plan)));
				scope()->update('strategy_plans', $id, ['data_columns' => json_encode(array_slice($show, 0, 12), JSON_UNESCAPED_UNICODE)]);
				$this->bumpPlan($id);
				flash('Saved.');
				return redirect('/strategy/' . $id);
			} else {
				[$meta, $blocks] = self::loggerImport($row);
				$meta['block'] = max(0, min(count($blocks) - 1, (int) $request->post('block', $meta['block'])));
				$show = array_values(array_intersect((array) $request->post('show', []), $meta['columns']));
				scope()->update('strategy_logger', $row['id'], ['columns_json' => json_encode($meta, JSON_UNESCAPED_UNICODE)]);
				scope()->update('strategy_plans', $id, ['data_columns' => json_encode(array_slice($show, 0, 12), JSON_UNESCAPED_UNICODE)]);
				$this->bumpPlan($id);
				flash('Saved.');
				return redirect('/strategy/' . $id);
			}
		}
		$liveColumns = $row ? [] : Telemetry::liveColumns(scope(), $plan);
		[$meta, $blocks] = $row ? self::loggerImport($row) : [$liveColumns ? ['columns' => $liveColumns, 'block' => 0] : null, []];
		return view('strategy/logger', [
			'title' => 'Logger data · ' . $plan['name'],
			'nav' => 'strategy',
			'plan' => $plan,
			'event' => scope()->findOrFail('events', $plan['event_id']),
			'row' => $row,
			'meta' => $meta,
			'blocks' => $blocks,
			'shown' => json_decode((string) $plan['data_columns'], true) ?: [],
			'live' => (bool) $liveColumns,
			'error' => $error,
		]);
	}

	/**
	 * A stored CSV import: [meta {columns, block, ...}, session blocks]. A row that is corrupt or empty reads as an
	 * import with no columns and no blocks.
	 */
	private static function loggerImport(array $row): array {
		$meta = json_decode((string) $row['columns_json'], true);
		$blocks = json_decode((string) $row['rows_json'], true);
		$meta = is_array($meta) ? $meta : [];
		$meta['columns'] = is_array($meta['columns'] ?? null) ? array_values(array_filter($meta['columns'], 'is_string')) : [];
		$meta['block'] = (int) ($meta['block'] ?? 0);
		return [$meta, is_array($blocks) ? array_values(array_filter($blocks, 'is_array')) : []];
	}

	/** Remove a CSV import, so the sheet shows live telemetry channels instead. */
	public function deleteLogger(Request $request, string $id): Response {
		$this->plan($id);
		$row = scope()->one('SELECT id FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $id]);
		if ($row) {
			scope()->delete('strategy_logger', $row['id']);
			scope()->update('strategy_plans', $id, ['data_columns' => null]);
			$this->bumpPlan($id);
			flash('Import deleted.');
		}
		return redirect('/strategy/' . $id . '/logger');
	}

	private function bumpPlan(string $id): void {
		\RaceWorks\Plans::touch(scope(), $id);
	}

	/**
	 * Logger values for the lap table: only the columns chosen on the Logger
	 * data page (plus a fuel-per-lap channel, for the fuel plan's figure).
	 *
	 * From a CSV import: the chosen session block, keyed by lap number.
	 * Otherwise, live from telemetry: keyed by the telemetry lap each row was
	 * filled from, and only laps after $afterMs (the sheet merges them in).
	 */
	private function loggerPayload(array $plan, int $afterMs = 0): ?array {
		$shown = json_decode((string) ($plan['data_columns'] ?? ''), true) ?: [];
		$row = scope()->one('SELECT columns_json, rows_json FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		if (!$row) {
			if (!$shown) {
				return null;
			}
			$live = (new Telemetry(scope()))->liveLogger($plan, $shown, $afterMs);
			return ['live' => true, 'columns' => $shown, 'byTelemetry' => (object) $live['laps'], 'since' => $afterMs, 'cursor' => $live['cursor']];
		}
		[$meta, $blocks] = self::loggerImport($row);
		$keep = array_flip(array_merge($shown, preg_grep('/fuel.?lap|fuellap|fuel.?per.?lap/i', $meta['columns']) ?: []));
		$laps = [];
		foreach ($blocks[$meta['block']] ?? [] as $r) {
			if ($r['lap'] !== null && !isset($laps[$r['lap']])) {
				$laps[(string) $r['lap']] = array_intersect_key($r['values'], $keep);
			}
		}
		return ['live' => false, 'columns' => $meta['columns'], 'laps' => (object) $laps];
	}

	/**
	 * Plan the weekend: one row per session (P1, P2, Q, R1…) makes all the
	 * run sheets at once, with the car's basics copied from the event's latest
	 * run sheet, and puts each session on the event schedule. Like the run
	 * sheet workbook's session list on the Data tab.
	 */
	public function weekend(Request $request, string $eventId): Response|string {
		require_can('strategy.edit');
		$event = scope()->findOrFail('events', $eventId);
		$zone = Lookup::eventZone($event);
		$entries = Lookup::entries($eventId);
		$prev = scope()->one('SELECT * FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY created_at DESC LIMIT 1', ['event' => $eventId]);
		$sets = array_column(RunSheetTires::inventory(scope())['sets'], 'name', 'id');
		$errors = [];
		$entryId = $request->str('entry_id') ?: ($prev['entry_id'] ?? array_key_first($entries));
		// Tank from the car, target lap from the event (src/RunSheetDefaults.php);
		// the event's latest run sheet when they aren't set.
		$defaults = new RunSheetDefaults(scope());
		$tankL = $defaults->tankForEntry($entryId) ?? ($prev ? (float) $prev['tank_capacity_l'] : null);
		$lapMs = $defaults->lapForEvent($eventId) ?? ($prev ? (int) $prev['target_lap_ms'] : null);
		$basics = [
			'entry_id' => $entryId,
			'tank' => $request->str('tank') ?: ($tankL !== null ? rtrim(rtrim(number_format((float) Units::litresTo($tankL, fuel_unit()), 2, '.', ''), '0'), '.') : ''),
			'rate' => $request->str('rate') ?: ($prev ? rtrim(rtrim(number_format((float) Units::litresTo((float) $prev['fuel_per_lap_l'], fuel_unit()), 3, '.', ''), '0'), '.') : ''),
			'lap' => $request->str('lap') ?: ($lapMs !== null ? Time::duration($lapMs) : ''),
		];
		$rows = $request->isPost() ? (array) $request->post('s', []) : [];
		if ($request->isPost()) {
			$tank = Units::toLitres(is_numeric($basics['tank']) ? (float) $basics['tank'] : null, fuel_unit());
			$rate = Units::toLitres(is_numeric($basics['rate']) ? (float) $basics['rate'] : null, fuel_unit());
			$lapMs = Time::parseDuration($basics['lap']);
			if (!$tank || !$rate || !$lapMs) {
				$errors['basics'] = 'Fill in the tank, fuel per lap and regular lap time.';
			}
			$sessions = [];
			foreach ($rows as $i => $r) {
				$name = trim(mb_substr((string) ($r['name'] ?? ''), 0, 80));
				if ($name === '') {
					continue;
				}
				$length = Time::parseDuration((string) ($r['length'] ?? ''));
				$date = (string) ($r['date'] ?? '');
				$start = $date !== '' && ($r['start'] ?? '') !== '' ? Time::toUtc($date . 'T' . $r['start'], $zone) : null;
				$pregrid = $date !== '' && ($r['pregrid'] ?? '') !== '' ? Time::toUtc($date . 'T' . $r['pregrid'], $zone) : null;
				if (!$length) {
					$errors['row' . $i] = $name . ': enter the session length (e.g. 0:30:00).';
					continue;
				}
				$sessions[] = ['name' => $name, 'mode' => isset(self::MODES[$r['mode'] ?? '']) ? $r['mode'] : 'practice', 'length' => $length,
					'start' => $start, 'pregrid' => $pregrid, 'set' => isset($sets[$r['set'] ?? '']) ? $r['set'] : null];
			}
			if (!$errors && !$sessions) {
				$errors['basics'] = 'Add at least one session.';
			}
			if (!$errors) {
				$inventory = RunSheetTires::inventory(scope());
				$setTires = array_column($inventory['sets'], 'tires', 'id');
				$entry = $basics['entry_id'] && isset($entries[$basics['entry_id']]) ? $basics['entry_id'] : null;
				$number = $entry ? scope()->value('SELECT race_number FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entry]) : null;
				$copy = $prev ? array_intersect_key($prev, array_flip(['reserve_l', 'fuel_per_lap_caution_l', 'fuel_per_lap_pace_l', 'fuel_per_lap_save_l',
					'full_fill_seconds', 'jug_fill_l', 'min_stop_ms', 'pit_lane_ms', 'min_drive_ms', 'max_stint_ms', 'max_drive_ms', 'drive_warn_ms', 'stint_rule_text', 'track_length_km',
					'fuel_warn_l', 'fuel_danger_l', 'laps_warn', 'laps_danger', 'caution_lap_factor', 'caution_fuel_factor', 'caution_laps', 'tire_base_tire_c', 'tire_base_track_c', 'cold_min_front_kpa',
					'cold_min_rear_kpa', 'hot_min_kpa', 'transit_fuel_l'])) : ['reserve_l' => 0];
				$made = scope()->transaction(function ($s) use ($sessions, $eventId, $entry, $number, $tank, $rate, $lapMs, $copy, $setTires, $zone) {
					$made = 0;
					foreach ($sessions as $x) {
						$planId = $s->insert('strategy_plans', $copy + [
							'event_id' => $eventId,
							'entry_id' => $entry,
							'name' => $x['name'],
							'mode' => $x['mode'],
							'race_start_at' => $x['start'],
							'pregrid_at' => $x['pregrid'],
							'race_length_ms' => $x['length'],
							'tank_capacity_l' => $tank,
							'fuel_per_lap_l' => $rate,
							'target_lap_ms' => $lapMs,
							'required_stops' => 0,
							'start_tires' => $x['set'] ? json_encode(['set_id' => $x['set'], 'tires' => $setTires[$x['set']] ?? []]) : null,
						]);
						if ($x['start']) {
							$s->insert('schedule_items', [
								'event_id' => $eventId,
								'starts_at' => $x['start'],
								'ends_at' => gmdate('Y-m-d H:i:s', strtotime($x['start'] . ' UTC') + intdiv($x['length'], 1000)),
								'title' => ($number ? '#' . $number . ' ' : '') . $x['name'],
								'entry_id' => $entry,
								'is_internal' => 0,
								'on_clock' => 1,
								'notes' => $x['pregrid'] ? 'Pre-grid closes ' . Time::local($x['pregrid'], $zone, 'g:i A') : null,
							]);
						}
						if ($x['pregrid']) {
							// A deadline on the pit clock.
							$s->insert('schedule_items', [
								'event_id' => $eventId,
								'starts_at' => $x['pregrid'],
								'title' => ($number ? '#' . $number . ' ' : '') . $x['name'] . ' grid closed',
								'entry_id' => $entry,
								'is_internal' => 1,
								'on_clock' => 1,
								'notes' => 'From the run sheet',
							]);
						}
						$made++;
					}
					return $made;
				});
				flash(plural($made, 'run sheet') . ' made' . ($made ? ' and added to the schedule where they have a start time' : '') . '.');
				return redirect('/events/' . $eventId . '/strategy');
			}
		}
		if (!$rows) {
			$dates = array_keys(Lookup::eventDates($event));
			// One blank row; the page adds another as each one is filled in.
			$rows[] = ['name' => '', 'mode' => 'practice', 'date' => $dates[0] ?? '', 'start' => '', 'pregrid' => '', 'length' => '', 'set' => ''];
		}
		return view('strategy/weekend', [
			'title' => 'Plan the weekend · ' . $event['name'],
			'nav' => 'strategy',
			'event' => $event,
			'entries' => $entries,
			'sets' => $sets,
			'dates' => Lookup::eventDates($event),
			'modes' => self::MODES,
			'basics' => $basics,
			'rows' => $rows,
			'errors' => $errors,
			'existing' => scope()->all('SELECT name, mode, race_start_at FROM strategy_plans WHERE team_id = :team_id AND event_id = :event ORDER BY race_start_at, name', ['event' => $eventId]),
			'zone' => $zone,
		]);
	}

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
			'fieldTiming' => self::fieldTimingBoot($event, $plan, $entry['race_number'] ?? null,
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
				'laps' => $this->laps($plan['id']),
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
			$payload['laps'] = $this->laps($plan['id']);
			$payload['planned_notes'] = (object) PlannedNotes::forPlan(scope(), $plan['id']);
			$payload['runs'] = $this->runs($plan['id']);
		}
		return Response::json($payload);
	}

	/** A browser tab's id (a UUID it keeps in sessionStorage), or null. */
	private static function clientId(mixed $raw): ?string {
		return is_string($raw) && Uuid::valid($raw) ? $raw : null;
	}

	/**
	 * Save a batch of new or changed laps from a browser's outbox. Each lap is
	 * merged on its own (storeLaps): a lap that clashes with someone else's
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
			$this->storeLaps($s, $plan, $incoming, $people, $saved, $rejected, $absorbed, $conflicts, $mergedInto);
		});
		SheetPresence::saved(scope(), $plan['id'], self::clientId($request->json()['client'] ?? null));
		RunSheetTires::rebuild(scope(), $plan['id']);
		RunSheetTires::syncInstalled(scope(), $plan['id']);
		FuelJugs::ensureStops(scope(), $plan['id']);
		self::syncTrackSession(scope(), $plan);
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
			'laps' => array_values(array_filter($this->laps($plan['id']), fn ($l) => in_array($l['id'], $saved, true))),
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

	/** The lap fields people edit, compared one by one when two saves meet (Concurrency). */
	private const LAP_FIELDS = ['flag', 'driver_person_id', 'lap_ms', 'is_pit', 'full_tank', 'fuel_save', 'excluded',
		'fuel_in_car_l', 'fuel_added_l', 'seconds_plugged', 'dash_fuel_used_l', 'notes', 'deleted'];
	private const LAP_LABELS = ['flag' => 'Flag', 'driver_person_id' => 'Driver', 'lap_ms' => 'Lap time', 'is_pit' => 'Pit stop',
		'full_tank' => 'Filled to full', 'fuel_save' => 'Fuel save', 'excluded' => 'Left out of averages', 'fuel_in_car_l' => 'Fuel in car',
		'fuel_added_l' => 'Fuel added', 'seconds_plugged' => 'Seconds plugged', 'dash_fuel_used_l' => 'Used dash', 'notes' => 'Notes',
		'deleted' => 'Deleted', 'stop_data' => 'Stop'];

	/**
	 * Store one saveLaps batch inside the plan's transaction: lock the plan,
	 * write each lap, then settle drivers (LapDriver) and reconcile.
	 *
	 * A lap sent with base (the row as that browser last had it; {} for a
	 * lap it created) is merged field by field with the stored row, and a
	 * clash leaves the lap unwritten with a conflict in $conflicts. A new lap on a lap number another
	 * person's row already has is the same lap: merged into that row against
	 * an empty base ($mergedInto: mine => theirs).
	 *
	 * @param array<string, int> $people
	 */
	public function storeLaps(Scope $s, array $plan, array $incoming, array $people, array &$saved, array &$rejected, array &$absorbed, array &$conflicts = [], array &$mergedInto = []): void {
		$created = [];
		$driverSet = [];
		// Lock the plan row first: telemetry filling this sheet takes the
		// same lock, so a lap save and a fill never interleave.
		$s->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
		foreach ($incoming as $lap) {
			$row = is_array($lap) ? $this->cleanLap($lap, $people) : null;
			if ($row === null) {
				$rejected[] = is_array($lap) ? ($lap['id'] ?? null) : null;
				continue;
			}
			$existing = $s->find('strategy_laps', $row['id']);
			if ($existing !== null && $existing['plan_id'] !== $plan['id']) {
				$rejected[] = $row['id'];
				continue;
			}
			if ($existing !== null) {
				// A lap sent with the copy it started from is always merged: with nothing changed since, the merge
				// is "apply what I changed", and a field this person left alone never overwrites a newer one. A lap
				// with no base (a page from before this protocol) is written whole.
				$base = Concurrency::base($lap);
				if ($base !== null) {
					$merged = $this->mergeLap($row, $existing, $this->lapView($base, true), $plan, $conflicts);
					if ($merged === null) {
						$conflicts[array_key_last($conflicts)]['sent_id'] = $row['id'];
						continue;
					}
					$row = $merged;
				}
				$this->updateLap($s, $plan, $row, $existing, $lap, $driverSet);
			} else {
				$row = Telemetry::absorbTwin($s, $plan['id'], $row, $absorbed);
				$twin = $row['deleted_at'] === null ? $s->one(
					'SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND seq = :seq AND deleted_at IS NULL AND id <> :id ORDER BY created_at LIMIT 1',
					['plan' => $plan['id'], 'seq' => $row['seq'], 'id' => $row['id']],
				) : null;
				if ($twin !== null) {
					// Someone else's row for this lap: the same lap, typed twice.
					$merged = $this->mergeLap(['id' => $twin['id'], 'seq' => (int) $twin['seq']] + $row, $twin, $this->lapView(null), $plan, $conflicts, 'insert');
					if ($merged === null) {
						// The lap this browser sent, so it knows which of its laps waits for an answer.
						$conflicts[array_key_last($conflicts)]['sent_id'] = $row['id'];
						continue;
					}
					$this->updateLap($s, $plan, $merged, $twin, [], $driverSet);
					$mergedInto[$row['id']] = $twin['id'];
					$saved[] = $twin['id'];
					continue;
				}
				if (!array_key_exists('dash_fuel_source', $row)) {
					$row = Telemetry::dashSource($row, null, Telemetry::DASH_TYPED);
				}
				if (!array_key_exists('lap_source', $row)) {
					$row['lap_source'] = $row['lap_ms'] === null ? null : Timing::MANUAL;
				}
				if ((int) $row['is_pit'] === 1 && (int) $row['driver_carried'] === 1) {
					$row['driver_person_id'] = null;
					$row['driver_carried'] = 0;
				}
				PlannedNotes::insertLap($s, $row + ['plan_id' => $plan['id'], 'created_by' => Auth::userId()]
					+ Concurrency::stamp([], Concurrency::changedPaths($this->lapView(null), $this->lapView($row))));
				$created[$row['id']] = $row;
				if ($row['driver_person_id'] !== null) {
					$driverSet[$row['id']] = null;
				}
			}
			$saved[] = $row['id'];
		}
		// New rows sent with no driver take the previous row's (in seq order, so a
		// batch carries it down); then each driver the crew set fills the blanks after it.
		uasort($created, fn ($x, $y) => $x['seq'] <=> $y['seq']);
		foreach ($created as $c) {
			if ($c['driver_person_id'] === null) {
				$d = LapDriver::forNewRow($s, $plan['id'], (int) $c['seq'], !empty($c['is_pit']));
				if ($d !== null) {
					$s->update('strategy_laps', $c['id'], ['driver_person_id' => $d, 'driver_carried' => 1], false);
				}
			}
		}
		foreach ($driverSet as $rid => $was) {
			LapDriver::cascade($s, $plan['id'], $rid, $was);
		}
		Telemetry::reconcile($s, $plan['id']);
		\RaceWorks\Plans::touch($s, $plan['id']);
	}

	/** Write a person's save over a stored lap: telemetry's values kept where it owns them (keepFilled), the pit tick's driver rules. */
	private function updateLap(Scope $s, array $plan, array $row, array $existing, array $lap, array &$driverSet): void {
		if ($row['driver_person_id'] !== null && $row['driver_person_id'] !== $existing['driver_person_id']) {
			$driverSet[$row['id']] = $existing['driver_person_id'];
		}
		if ($row['driver_person_id'] === $existing['driver_person_id']) {
			unset($row['driver_carried']);
		}
		$kept = Telemetry::dashSource(Telemetry::keepFilled($row, $existing, Auth::userId(),
			isset($lap['is_pit_seen']) && $lap['is_pit_seen'] !== null ? (int) (bool) $lap['is_pit_seen'] : null,
			isset($lap['flag_seen']) && in_array($lap['flag_seen'], self::FLAGS, true) ? $lap['flag_seen'] : null,
			isset($lap['dash_seen']) && is_numeric($lap['dash_seen']) ? (float) $lap['dash_seen'] : null), $existing, Telemetry::DASH_TYPED);
		if (!empty($kept['_dash_restored'])) {
			$kept['dash_fuel_source'] = Telemetry::DASH_TELEMETRY;   // a cleared typed reading: telemetry's is back
		}
		unset($kept['_dash_restored']);
		$changed = Concurrency::changedPaths($this->lapView($existing), $this->lapView(array_merge($existing, $kept)));
		$s->update('strategy_laps', $row['id'], array_diff_key($kept, ['id' => 1]) + Concurrency::stamp($existing, $changed), false);
		if ((int) $existing['is_pit'] === 0 && (int) ($s->find('strategy_laps', $row['id'])['is_pit'] ?? 0) === 1) {
			LapDriver::pitTicked($s, $row['id']);
		} elseif ((int) $existing['is_pit'] === 1 && empty($row['is_pit'])) {
			LapDriver::pitUnticked($s, $row['id']);
		}
	}

	/**
	 * A lap as the merge compares it: the editable fields, a driver only when typed (a carried copy counts as
	 * none), deleted as 0/1, and the stop's data leaf by leaf (stop_data.readings.FL.kpa). $raw: a browser's
	 * copy, whose stop data is cleaned first so it rounds like the stored one. Null: a lap nobody has typed.
	 */
	private function lapView(?array $r, bool $raw = false): array {
		$v = ['flag' => null, 'driver_person_id' => null, 'lap_ms' => null, 'is_pit' => 0, 'full_tank' => 0, 'fuel_save' => 0, 'excluded' => 0,
			'fuel_in_car_l' => null, 'fuel_added_l' => null, 'seconds_plugged' => null, 'dash_fuel_used_l' => null, 'notes' => null, 'deleted' => 0];
		if ($r === null) {
			return $v;
		}
		foreach (self::LAP_FIELDS as $f) {
			if (array_key_exists($f, $r) && $f !== 'deleted' && $f !== 'driver_person_id') {
				$v[$f] = in_array($f, ['is_pit', 'full_tank', 'fuel_save', 'excluded'], true) ? (int) (bool) $r[$f] : $r[$f];
			}
		}
		$v['driver_person_id'] = !empty($r['driver_carried']) || !empty($r['driver_prefilled']) ? null : ($r['driver_person_id'] ?? null);
		$v['deleted'] = !empty($r['deleted']) || !empty($r['deleted_at']) ? 1 : 0;
		$stop = $r['stop_data'] ?? null;
		if ($raw) {
			$stop = $this->cleanStop($stop);
		}
		$stop = is_string($stop) ? json_decode($stop, true) : $stop;
		return $v + Concurrency::flatten(is_array($stop) ? $stop : [], 'stop_data');
	}

	/**
	 * Merge a person's lap ($row, cleaned) with the stored one against their base. Returns the row to write
	 * (their unchanged fields replaced by what is stored now), or null after adding a conflict.
	 */
	private function mergeLap(array $row, array $existing, array $base, array $plan, array &$conflicts, string $kind = 'edit'): ?array {
		$current = $this->lapView($existing);
		$mine = $this->lapView($row);
		// Notes telemetry changed since the copy (a refuel, a stop waiting) are not someone's change: mine is
		// merged over them, keeping them.
		$notes = PlannedNotes::overAuto($base['notes'] ?? null, $current['notes'], $mine['notes'], [Telemetry::class, 'isAutoNote']);
		if ($notes !== null) {
			[$base['notes'], $mine['notes']] = $notes;
			$row['notes'] = $notes[1];
		}
		$keys = array_values(array_unique(array_merge(array_keys($base), array_keys($current), array_keys($mine))));
		// A stop reading missing from the base was blank there.
		$base += array_fill_keys($keys, null);
		// Fields telemetry or timing filled are settled by keepFilled, as for one person.
		$skip = [];
		if (!in_array($existing['lap_source'] ?? null, [null, Timing::MANUAL], true)) {
			$skip[] = 'lap_ms';
		}
		if ((int) ($existing['telemetry_flag'] ?? 0) === 1) {
			$skip[] = 'flag';
		}
		if ((int) ($existing['telemetry_pit'] ?? 0) === 1 && (int) ($existing['telemetry_pit_crew'] ?? 0) === 0) {
			array_push($skip, 'is_pit', 'full_tank');
		}
		if (($existing['dash_fuel_source'] ?? null) === Telemetry::DASH_TELEMETRY) {
			$skip[] = 'dash_fuel_used_l';
		}
		$compare = array_values(array_diff($keys, $skip, ['deleted']));
		$fields = [];
		$conflictKind = $kind;
		if ($mine['deleted'] === 1 && $base['deleted'] === 0) {
			$fields = $current['deleted'] === 1 ? [] : Concurrency::theirChanges($current, $base, $compare);
			$conflictKind = 'delete_mine';
		} elseif ($current['deleted'] === 1 && $base['deleted'] === 0) {
			$fields = [['path' => 'deleted', 'base' => 0, 'mine' => 0, 'theirs' => 1]];
			$conflictKind = 'deleted_theirs';
		}
		$m = Concurrency::merge($current, $base, $mine, $compare, $skip);
		if (!$fields && $m['conflicts']) {
			$fields = $m['conflicts'];
			$conflictKind = $kind;
		}
		if ($fields) {
			$now = array_values(array_filter($this->laps($plan['id'], true), fn ($l) => $l['id'] === $existing['id']));
			$conflicts[] = Concurrency::conflict(['type' => 'lap', 'id' => $existing['id'], 'label' => $this->lapLabel($existing)],
				$conflictKind, $fields, self::LAP_LABELS, $existing, $now[0] ?? null);
			return null;
		}
		foreach (self::LAP_FIELDS as $f) {
			if ($f === 'deleted' || in_array($f, $m['changed'], true)) {
				continue;
			}
			$row[$f] = $existing[$f];
			if ($f === 'driver_person_id') {
				$row['driver_carried'] = (int) $existing['driver_carried'];
			}
		}
		if (!in_array('deleted', $m['changed'], true) && $mine['deleted'] === $base['deleted']) {
			$row['deleted_at'] = $existing['deleted_at'];
		}
		$stopPaths = array_filter($m['changed'], fn ($k) => str_starts_with($k, 'stop_data.'));
		if (!$stopPaths) {
			$row['stop_data'] = $existing['stop_data'];
		} else {
			$flat = array_filter($current, fn ($k) => str_starts_with($k, 'stop_data.'), ARRAY_FILTER_USE_KEY);
			foreach ($stopPaths as $k) {
				$flat[$k] = $m['merged'][$k];
			}
			$doc = Concurrency::unflatten($flat)['stop_data'] ?? [];
			$row['stop_data'] = $doc ? json_encode($doc, JSON_UNESCAPED_UNICODE) : null;
		}
		return $row;
	}

	/** "Lap 12", "P2" for a pace row, as the sheet numbers them (pace rows don't count as laps). */
	private function lapLabel(array $lap): string {
		$plan = $lap['plan_id'];
		$pace = $lap['flag'] === 'P';
		$n = (int) scope()->value(
			"SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :p AND deleted_at IS NULL AND seq <= :seq AND (flag = 'P') = :pace",
			['p' => $plan, 'seq' => (int) $lap['seq'], 'pace' => $pace ? 1 : 0],
		);
		return ($pace ? 'P' : 'Lap ') . max(1, $n);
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
	 * What field-timing.js needs for a run sheet (or its track map): the
	 * event's live timing (its Red Mist event, the primary, and its Race
	 * Monitor race, the backup; either may be missing), our car, every car we
	 * have entered, what a stop costs, and where to send our laps (null: this
	 * page doesn't). Null when the event has neither source.
	 */
	public static function fieldTimingBoot(array $event, array $plan, mixed $car, int $pitLossMs, ?string $post): ?array {
		$race = $event['race_monitor_race'] ?: null;
		$redmist = $event['redmist_event'] ? (int) $event['redmist_event'] : null;
		if ($race === null && $redmist === null) {
			return null;
		}
		return [
			'race' => $race,
			'redmist' => $redmist,
			'car' => $car === null || $car === '' ? null : (string) $car,
			'ours' => array_values(array_filter(array_map('strval', scope()->column(
				'SELECT race_number FROM event_entries WHERE team_id = :team_id AND event_id = :event AND race_number IS NOT NULL', ['event' => $event['id']],
			)))),
			'pitLossMs' => $pitLossMs,
			'host' => (string) ($_SERVER['HTTP_HOST'] ?? ''),
			// Sends our car's laps to the server (kept for the car; fill the log when on).
			'post' => $post,
			// Live timing on for this sheet: off, no screen reads Red Mist or Race Monitor.
			'on' => (bool) $plan['timing_fill'],
			// Where the page gets a Red Mist token; null reads Red Mist anonymously.
			'redmistToken' => $redmist !== null && \RaceWorks\RedMistToken::configured() ? url('/strategy/' . $plan['id'] . '/redmist-token') : null,
		];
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
			return Response::error('No Red Mist pit report for this sheet.', 404);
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
			return Response::error('Another screen or the bridge is sending this car\'s official laps.', 409, ['code' => 'not_writer', 'writer' => $writer]);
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

	/** A save refused by a merge: 409 with the conflicts (Concurrency::conflict). */
	private static function conflictReply(ConflictException $e): Response {
		return Response::error('Someone else changed this since the page loaded it.', 409, ['code' => 'conflict', 'conflicts' => $e->conflicts]);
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
		$laps = self::syncTrackSession(scope(), $plan);
		if ($laps === null) {
			flash('Choose the car for this run sheet first (Settings).', 'error');
		} else {
			flash("Session updated: {$laps} laps (pace laps included).");
		}
		return redirect('/strategy/' . $id);
	}

	/**
	 * Keep the event's Sessions tab in step with the lap log: a run sheet
	 * with laps is a track session, so its laps count toward the car's and
	 * every installed part's mileage without typing them in twice. Called
	 * after every lap save; the same session is updated, never duplicated.
	 * Pace laps count, as they're still distance on the car. If every lap
	 * is deleted, a session this made is removed again.
	 *
	 * Returns the lap count, or null when the run sheet has no car.
	 */
	public static function syncTrackSession(Scope $s, array $plan, bool $audit = true): ?int {
		// Under the plan row's lock, reading session_id afresh: two syncs at
		// once (a telemetry lap and the event page) mustn't both create one.
		return $s->transaction(function () use ($s, $plan, $audit) {
			$plan['session_id'] = $s->value('SELECT session_id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
			return self::syncTrackSessionLocked($s, $plan, $audit);
		});
	}

	private static function syncTrackSessionLocked(Scope $s, array $plan, bool $audit): ?int {
		$assetId = $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE id = :id AND team_id = :team_id', ['id' => $plan['entry_id']]) : null;
		if (!$assetId) {
			return null;
		}
		$existing = $plan['session_id'] ? $s->one('SELECT * FROM track_sessions WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['session_id']]) : null;
		$laps = (int) $s->value('SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $plan['id']]);
		if ($laps === 0) {
			if ($existing && ($existing['notes'] ?? '') === 'From the run sheet') {
				$s->update('strategy_plans', $plan['id'], ['session_id' => null], false);
				$s->delete('track_sessions', $existing['id']);
			}
			return 0;
		}
		$event = $s->findOrFail('events', $plan['event_id']);
		// Start: the planned start, else when the first lap was typed.
		$firstMs = $s->value('SELECT MIN(entered_ms) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL', ['plan' => $plan['id']]);
		$start = $plan['race_start_at'] ?? ($firstMs ? gmdate('Y-m-d H:i:s', intdiv((int) $firstMs, 1000)) : ($existing['starts_at'] ?? Time::nowUtc()));
		$data = [
			'event_id' => $event['id'],
			'asset_id' => $assetId,
			'layout_id' => $event['layout_id'],
			'kind' => $plan['mode'] ?? 'race',
			'name' => $plan['name'],
			'starts_at' => $start,
			'laps' => $laps,
		];
		if ($existing) {
			// Only write when something changed, so the change log doesn't get a line for every lap.
			if (array_diff_assoc(array_map('strval', $data), array_map('strval', array_intersect_key($existing, $data)))) {
				if ($audit) {
					$s->update('track_sessions', $existing['id'], $data);
				} else {
					Telemetry::write($s, 'track_sessions', $existing['id'], $data);
				}
			}
		} else {
			$sessionId = $s->insert('track_sessions', $data + ['notes' => 'From the run sheet'], $audit);
			$s->update('strategy_plans', $plan['id'], ['session_id' => $sessionId], false);
		}
		return $laps;
	}

	/**
	 * Best lap and measured fuel per lap as the run sheet page worked them
	 * out (its Stats table), kept for the car's history and for estimating
	 * fuel at tracks the car hasn't run. Written without a change-log line:
	 * it's a figure derived from laps that are already logged.
	 */
	/**
	 * Per event, for a car: best lap over all its run sheets, and the fuel per
	 * lap from its final session (the last one by start time with a measured
	 * figure; usually the last race), turned into fuel per km so it carries
	 * over to tracks of a different length.
	 *
	 * Fuel per lap comes from the sheet's Stats (full-to-full stops and dash
	 * readings); a sheet without those falls back to its fuel plan's pump-out
	 * (installed − pumped out, over its green laps).
	 *
	 * @return array<string, array{best_ms: ?int, fuel_per_lap_l: ?float, fuel_per_km_l: ?float, from: ?string}> keyed by event id
	 */
	public static function carHistory(string $assetId, ?string $eventId = null): array {
		$out = [];
		foreach (scope()->all(
			"SELECT sp.id, sp.event_id, sp.name, sp.track_length_km, sp.summary_best_ms, sp.summary_fuel_per_lap_l, sp.start_fuel_l, sp.pumpout_l,
				(SELECT COUNT(*) FROM strategy_laps l WHERE l.plan_id = sp.id AND l.deleted_at IS NULL AND l.flag <> 'P') AS green_laps
			 FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset" . ($eventId ? ' AND sp.event_id = :event' : '') . "
			 ORDER BY COALESCE(sp.race_start_at, sp.created_at)",
			['asset' => $assetId] + ($eventId ? ['event' => $eventId] : []),
		) as $p) {
			$e = &$out[$p['event_id']];
			$e ??= ['best_ms' => null, 'fuel_per_lap_l' => null, 'fuel_per_km_l' => null, 'from' => null];
			if ($p['summary_best_ms'] !== null && ($e['best_ms'] === null || (int) $p['summary_best_ms'] < $e['best_ms'])) {
				$e['best_ms'] = (int) $p['summary_best_ms'];
			}
			$rate = $p['summary_fuel_per_lap_l'] !== null ? (float) $p['summary_fuel_per_lap_l'] : null;
			if ($rate === null && $p['start_fuel_l'] !== null && $p['pumpout_l'] !== null && $p['green_laps'] > 0) {
				$rate = ((float) $p['start_fuel_l'] - (float) $p['pumpout_l']) / (int) $p['green_laps'];
			}
			if ($rate !== null && $rate > 0) {
				// Ordered by start, so the last one wins: the final session.
				$e['fuel_per_lap_l'] = $rate;
				$e['fuel_per_km_l'] = (float) $p['track_length_km'] > 0 ? $rate / (float) $p['track_length_km'] : null;
				$e['from'] = $p['name'];
			}
			unset($e);
		}
		return $out;
	}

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
		foreach ($this->laps($id) as $l) {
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

	// ── Helpers ───────────────────────────────────────────────────────────────

	/** The plan's own columns the browser's engine reads (planPayload, PaceHistory). */
	public const PLAN_KEYS = ['id', 'name', 'mode', 'race_start_at', 'race_length_ms', 'track_length_km', 'tank_capacity_l', 'reserve_l', 'start_fuel_l',
		'fuel_per_lap_l', 'fuel_per_lap_caution_l', 'fuel_per_lap_pace_l', 'fuel_per_lap_save_l', 'target_lap_ms', 'full_fill_seconds',
		'jug_fill_l', 'required_stops', 'min_stop_ms', 'pit_lane_ms', 'min_drive_ms', 'max_stint_ms', 'max_drive_ms', 'drive_warn_ms', 'stint_rule_text', 'session_id',
		'fuel_warn_l', 'fuel_danger_l', 'laps_warn', 'laps_danger', 'caution_lap_factor', 'caution_fuel_factor', 'caution_laps',
		'tire_base_tire_c', 'tire_base_track_c', 'cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa',
		'transit_fuel_l', 'intended_laps', 'pumpout_l', 'dash_start_l', 'dash_end_l',
		'summary_best_ms', 'summary_avg_green_ms', 'summary_fuel_per_lap_l', 'summary_fuel_laps', 'timing_fill', 'retired_lap', 'retired_at'];

	private function plan(string $id): array {
		return scope()->findOrFail('strategy_plans', $id);
	}

	/**
	 * Everything the browser's engine needs about the plan: the plan's inputs,
	 * plus the event's fueling mode, each driver's fuel rates and the fuel
	 * measured by jug weighing at each stop.
	 */
	private function planPayload(array $plan, int $loggerAfterMs = 0): array {
		$payload = array_intersect_key($plan, array_flip(self::PLAN_KEYS));
		$payload['start_tires'] = $plan['start_tires'] ? json_decode($plan['start_tires'], true) : null;
		$event = scope()->find('events', $plan['event_id']);
		$payload['fueling'] = $event['fueling'] ?? 'rig';
		$payload['density'] = fuel_density($event);
		$payload['data_columns'] = json_decode((string) ($plan['data_columns'] ?? ''), true) ?: [];
		$payload['logger'] = $this->loggerPayload($plan, $loggerAfterMs);
		// Legal tire minimums: the run sheet's own, else the series rules.
		$rules = !empty($event['series_id']) ? scope()->one(
			'SELECT short_name, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa, tire_rules FROM series WHERE team_id = :team_id AND id = :id',
			['id' => $event['series_id']],
		) : null;
		foreach (['cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa'] as $k) {
			if (($payload[$k] ?? null) === null && ($rules[$k] ?? null) !== null) {
				$payload[$k] = $rules[$k];
			}
		}
		$payload['tire_rules'] = $rules['tire_rules'] ?? null;
		$payload['previous_fuel'] = $this->previousFuelRate($plan);
		$payload['prior_pace'] = $this->priorPace($plan);
		$payload['odometer'] = $this->odometerPayload($plan);
		$payload['driver_rates'] = (object) $this->driverRates($plan['event_id']);
		if ($payload['fueling'] === 'jugs') {
			$jugs = FuelJugs::forStrategy(scope(), $plan['id'], fuel_density($event));
			$payload['fuel_stops'] = $jugs['stops'];
			$payload['measured_jug_fill_l'] = $jugs['avg_fill_l'];
		} else {
			$payload['fuel_stops'] = [];
			$payload['measured_jug_fill_l'] = null;
		}
		return $payload;
	}

	/** [person_id => [green_l, caution_l, save_l]] for drivers with their own rates at this event. */
	private function driverRates(string $eventId): array {
		$rates = [];
		foreach (scope()->all(
			'SELECT person_id, fuel_green_l, fuel_caution_l, fuel_save_l FROM event_assignments
			 WHERE team_id = :team_id AND event_id = :event
			 AND (fuel_green_l IS NOT NULL OR fuel_caution_l IS NOT NULL OR fuel_save_l IS NOT NULL)',
			['event' => $eventId],
		) as $r) {
			$rates[$r['person_id']] = ['green_l' => $r['fuel_green_l'], 'caution_l' => $r['fuel_caution_l'], 'save_l' => $r['fuel_save_l']];
		}
		return $rates;
	}

	/**
	 * Switch the event's fueling between the rig and jugs from a sheet. The mode belongs to the event (Edit event shows
	 * the same field), so every sheet at the event changes: their revisions move and each picks it up on its next poll.
	 */
	public function setFueling(Request $request, string $id): Response {
		$plan = $this->plan($id);
		$mode = (string) ($request->json()['fueling'] ?? '');
		if (!in_array($mode, ['rig', 'jugs'], true)) {
			return Response::error('Fueling is the rig or jugs.', 422);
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

	/** The car this run sheet is for, or null. */
	private function planAsset(array $plan): ?array {
		$assetId = $plan['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		return $assetId ? scope()->find('assets', (string) $assetId) : null;
	}

	/** Odometer start / end for the fuel plan, in the car's odometer unit. */
	private function odometerPayload(array $plan): ?array {
		$asset = $this->planAsset($plan);
		if (!$asset) {
			return null;
		}
		$unit = \RaceWorks\Odometer::unit($asset);
		$out = ['unit' => $unit, 'start' => null, 'end' => null];
		foreach (scope()->all('SELECT which, odometer_km FROM odometer_readings WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]) as $r) {
			if ($r['which']) {
				$out[$r['which']] = round((float) Units::kmTo((float) $r['odometer_km'], $unit), 1);
			}
		}
		return $out;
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

	/**
	 * What the previous session for this car actually burned, measured by
	 * pumping out (else by the dash): the next sheet offers it as its L/lap.
	 *
	 * @return array{plan: string, rate: float, how: string}|null
	 */
	private function previousFuelRate(array $plan): ?array {
		if (!$plan['entry_id']) {
			return null;
		}
		foreach (scope()->all(
			'SELECT id, name, start_fuel_l, pumpout_l, dash_start_l, dash_end_l FROM strategy_plans
			 WHERE team_id = :team_id AND entry_id = :entry AND id <> :id
			 AND COALESCE(race_start_at, created_at) <= COALESCE(:start, :created)
			 AND ((start_fuel_l IS NOT NULL AND pumpout_l IS NOT NULL) OR (dash_start_l IS NOT NULL AND dash_end_l IS NOT NULL))
			 ORDER BY COALESCE(race_start_at, created_at) DESC LIMIT 5',
			['entry' => $plan['entry_id'], 'id' => $plan['id'], 'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		) as $p) {
			$laps = (int) scope()->value(
				"SELECT COUNT(*) FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND flag <> 'P'",
				['plan' => $p['id']],
			);
			if ($laps < 1) {
				continue;
			}
			if ($p['start_fuel_l'] !== null && $p['pumpout_l'] !== null) {
				return ['plan' => $p['name'], 'rate' => round(((float) $p['start_fuel_l'] - (float) $p['pumpout_l']) / $laps, 3), 'how' => 'pump'];
			}
			return ['plan' => $p['name'], 'rate' => round(((float) $p['dash_start_l'] - (float) $p['dash_end_l']) / $laps, 3), 'how' => 'dash'];
		}
		return null;
	}

	/** An event's layout (e, with its layout as tl): the one it names, else its track's default. */
	private const LAYOUT_SQL = \RaceWorks\TrackMap::EVENT_LAYOUT_SQL;

	/**
	 * This car's pace on its latest earlier race sheet at the same track and layout
	 * (an event naming no layout runs the track's default): the average green lap from the
	 * newest sheet that stored one, with that sheet's best; else, from sheets
	 * that store only a best, the newest best. The run sheet assumes it after
	 * the start until its own first green lap (S.startPace). Race sheets only:
	 * a qualifying or practice average is run light, not at race pace.
	 *
	 * @return array{avg_green_ms: ?int, best_ms: ?int, plan: string, event: string}|null
	 */
	private function priorPace(array $plan): ?array {
		$here = scope()->one(
			'SELECT en.asset_id, COALESCE(e.track_id, tl.track_id) AS track_id, ' . self::LAYOUT_SQL . ' AS layout_id
			 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 WHERE sp.team_id = :team_id AND sp.id = :id',
			['id' => $plan['id']],
		);
		if ($here === null || $here['track_id'] === null) {
			return null;
		}
		$bestOnly = null;
		foreach (scope()->all(
			'SELECT sp.name, sp.summary_avg_green_ms, sp.summary_best_ms, e.name AS event
			 FROM strategy_plans sp JOIN events e ON e.id = sp.event_id JOIN event_entries en ON en.id = sp.entry_id
			 LEFT JOIN track_layouts tl ON tl.id = e.layout_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.id <> :id AND sp.mode = :mode
			 AND COALESCE(e.track_id, tl.track_id) = :track AND ' . self::LAYOUT_SQL . ' <=> :layout
			 AND COALESCE(sp.race_start_at, sp.created_at) < COALESCE(:start, :created)
			 AND (sp.summary_avg_green_ms IS NOT NULL OR sp.summary_best_ms IS NOT NULL)
			 ORDER BY COALESCE(sp.race_start_at, sp.created_at) DESC LIMIT 20',
			['asset' => $here['asset_id'], 'id' => $plan['id'], 'mode' => 'race', 'track' => $here['track_id'], 'layout' => $here['layout_id'],
				'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		) as $p) {
			$out = ['avg_green_ms' => $p['summary_avg_green_ms'] !== null ? (int) $p['summary_avg_green_ms'] : null,
				'best_ms' => $p['summary_best_ms'] !== null ? (int) $p['summary_best_ms'] : null, 'plan' => $p['name'], 'event' => $p['event']];
			if ($out['avg_green_ms'] !== null) {
				return $out;
			}
			$bestOnly ??= $out;
		}
		return $bestOnly;
	}

	/** The server's clock in ms, so every browser can line up the lap clock. */
	private static function nowMs(): int {
		return (int) round(microtime(true) * 1000);
	}

	/** What's recorded about each practice run, keyed by the pit lap that started it. */
	private function runs(string $planId): array {
		$out = [];
		foreach (scope()->all('SELECT id, after_lap_id, data, edit_rev FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $planId]) as $r) {
			$data = json_decode($r['data'], true) ?: [];
			// Keep empty start / end as {} on the way out (see saveRun).
			$data['start'] = (object) ($data['start'] ?? []);
			$data['end'] = (object) ($data['end'] ?? []);
			$out[] = ['id' => $r['id'], 'after_lap_id' => $r['after_lap_id'], 'data' => $data, 'edit_rev' => (int) $r['edit_rev']];
		}
		return $out;
	}

	/**
	 * Save one run's start / end record (practice). Anyone who can edit the
	 * run sheet or the garage can do this, so the crew types pressures while
	 * the engineer types laps. base: the record as the page had it. Readings
	 * merge one by one: cold pressures from one person and hot pressures from
	 * another both land; two values for one reading answer 409.
	 */
	public function saveRun(Request $request, string $id): Response {
		if (!can('strategy.edit') && !can('garage.edit')) {
			throw new HttpException(403);
		}
		$plan = $this->plan($id);
		$body = $request->json();
		$after = $body['after_lap_id'] ?? null;
		if ($after !== null) {
			$lap = scope()->find('strategy_laps', (string) $after);
			if ($lap === null || $lap['plan_id'] !== $plan['id'] || !$lap['is_pit']) {
				return Response::json(['error' => 'That run does not start after a pit stop on this sheet.'], 400);
			}
		}
		$data = $this->cleanRun(is_array($body['data'] ?? null) ? $body['data'] : []);
		$base = Concurrency::base($body);
		$base = $base === null ? null : $this->cleanRun($base);
		try {
			scope()->transaction(function () use ($plan, $after, $data, $base) {
				// The plan row first, so two first saves of one run make one row.
				scope()->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
				$existing = scope()->one(
					'SELECT * FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan AND ' . ($after === null ? 'after_lap_id IS NULL' : 'after_lap_id = :after') . ' FOR UPDATE',
					['plan' => $plan['id']] + ($after === null ? [] : ['after' => $after]),
				);
				if ($existing && $base !== null) {
					$current = Concurrency::flatten(json_decode((string) $existing['data'], true) ?: []);
					$mine = Concurrency::flatten($data);
					$keys = array_values(array_unique(array_merge(array_keys($current), array_keys($mine), array_keys(Concurrency::flatten($base)))));
					// A reading missing from the base was blank there.
					$was = Concurrency::flatten($base) + array_fill_keys($keys, null);
					$m = Concurrency::merge($current, $was, $mine, $keys);
					if ($m['conflicts']) {
						throw new ConflictException([Concurrency::conflict(['type' => 'run', 'id' => $existing['id'], 'label' => 'Run'], 'edit', $m['conflicts'], self::RUN_LABELS, $existing,
							array_values(array_filter($this->runs($plan['id']), fn ($r) => $r['id'] === $existing['id']))[0] ?? null)]);
					}
					$data = Concurrency::unflatten($m['merged']) + ['start' => [], 'end' => []];
				}
				// (object): an empty start or end is stored as {} not [], so the page
				// can add readings to it.
				$json = json_encode(['start' => (object) $data['start'], 'end' => (object) $data['end']] + $data, JSON_UNESCAPED_UNICODE);
				if ($existing) {
					scope()->update('strategy_runs', $existing['id'], ['data' => $json]);
					$changed = Concurrency::changedPaths(Concurrency::flatten(json_decode((string) $existing['data'], true) ?: []), Concurrency::flatten($data));
					scope()->update('strategy_runs', $existing['id'], Concurrency::stamp($existing, $changed), false);
				} else {
					scope()->insert('strategy_runs', ['plan_id' => $plan['id'], 'after_lap_id' => $after, 'data' => $json] + Concurrency::stamp([], array_keys(Concurrency::flatten($data))));
				}
			});
		} catch (ConflictException $e) {
			return self::conflictReply($e);
		}
		SheetPresence::saved(scope(), $plan['id'], self::clientId($body['client'] ?? null));
		// The pressure method's results, as worked out on the sheet: the next
		// run sheet's baseline and the tire set history read this.
		if (is_array($body['summary'] ?? null)) {
			$summary = json_encode($body['summary'], JSON_UNESCAPED_UNICODE);
			if (strlen($summary) < 20000) {
				scope()->update('strategy_plans', $plan['id'], ['tire_summary' => $summary], false);
			}
		}
		\RaceWorks\Plans::touch(scope(), $plan['id']);
		$revision = \RaceWorks\Plans::revision(scope(), $plan['id']);
		return Response::json(['ok' => true, 'revision' => $revision, 'runs' => $this->runs($plan['id'])]);
	}

	/** What each part of a run's record is called, for a conflict (by its first path part, or the whole path). */
	private const RUN_LABELS = ['start.baseline' => 'Baseline pressure', 'start.cold' => 'Cold pressure', 'start.target' => 'Target pressure',
		'start.weather' => 'Weather at the start', 'start.setup' => 'Setup', 'end.hot' => 'Hot reading', 'end.bled' => 'Bled to',
		'end.weather' => 'Weather at the end', 'end.brakes' => 'Brake temperature', 'end.driver' => 'Driver notes', 'end.engineer' => 'Engineer notes'];

	/**
	 * Keep only known fields in range. Readings arrive as kPa and °C.
	 *   start: cold {pos: kpa}, target {pos: kpa}, weather {air_c, track_c, humidity, sky}, setup
	 *   end:   hot {pos: {kpa, in_c, mid_c, out_c}}, brakes {pos: {disc_c, caliper_c}}, driver, engineer
	 */
	private function cleanRun(array $d): array {
		$positions = RunSheetTires::positions(scope());
		$num = fn ($v, float $min, float $max) => is_numeric($v) && (float) $v >= $min && (float) $v <= $max ? round((float) $v, 2) : null;
		$text = fn ($v, int $max) => ($t = trim(mb_substr((string) ($v ?? ''), 0, $max))) === '' ? null : $t;
		$perPos = function ($src, array $ranges) use ($positions, $num) {
			$out = [];
			foreach ((array) $src as $pos => $vals) {
				$pos = strtoupper((string) $pos);
				if (!in_array($pos, $positions, true)) {
					continue;
				}
				if (!is_array($ranges[0] ?? null)) {
					// single value per position
					if (($v = $num($vals, $ranges[0], $ranges[1])) !== null) {
						$out[$pos] = $v;
					}
					continue;
				}
				foreach ($ranges as [$key, $min, $max]) {
					if (is_array($vals) && ($v = $num($vals[$key] ?? null, $min, $max)) !== null) {
						$out[$pos][$key] = $v;
					}
				}
			}
			return $out ?: null;
		};
		$start = $d['start'] ?? [];
		$end = $d['end'] ?? [];
		$weather = array_filter([
			'air_c' => $num($start['weather']['air_c'] ?? null, -40, 70),
			'track_c' => $num($start['weather']['track_c'] ?? null, -40, 90),
			'tire_c' => $num($start['weather']['tire_c'] ?? null, -40, 150),
			'humidity' => $num($start['weather']['humidity'] ?? null, 0, 100),
			'sky' => $text($start['weather']['sky'] ?? null, 40),
		], fn ($v) => $v !== null);
		$endWeather = array_filter([
			'air_c' => $num($end['weather']['air_c'] ?? null, -40, 70),
			'track_c' => $num($end['weather']['track_c'] ?? null, -40, 90),
		], fn ($v) => $v !== null);
		$out = [
			'start' => array_filter([
				'baseline' => $perPos($start['baseline'] ?? [], [0, 1000]),
				'cold' => $perPos($start['cold'] ?? [], [0, 1000]),
				'target' => $perPos($start['target'] ?? [], [0, 1000]),
				'weather' => $weather ?: null,
				'setup' => $text($start['setup'] ?? null, 2000),
			], fn ($v) => $v !== null),
			'end' => array_filter([
				'hot' => $perPos($end['hot'] ?? [], [['kpa', 0, 1000], ['in_c', -50, 300], ['mid_c', -50, 300], ['out_c', -50, 300], ['avg_c', -50, 300]]),
				'bled' => $perPos($end['bled'] ?? [], [0, 1000]),
				'weather' => $endWeather ?: null,
				'brakes' => $perPos($end['brakes'] ?? [], [['disc_c', -50, 1500], ['caliper_c', -50, 600]]),
				'driver' => $text($end['driver'] ?? null, 4000),
				'engineer' => $text($end['engineer'] ?? null, 4000),
			], fn ($v) => $v !== null),
		];
		return $out;
	}

	/** The sheet's laps as the browser takes them; $withDeleted: deleted rows too (marked deleted: 1), for a conflict's current row. */
	private function laps(string $planId, bool $withDeleted = false): array {
		$rows = scope()->all(
			'SELECT id, seq, edit_rev, deleted_at IS NOT NULL AS deleted, flag, driver_person_id, lap_ms, is_pit, full_tank, fuel_save, excluded, fuel_in_car_l, fuel_added_l, seconds_plugged, dash_fuel_used_l, dash_fuel_source, stop_data, notes, entered_ms,
				telemetry_fuel_used_l, telemetry_fuel_before_l, telemetry_fuel_after_l, telemetry_fuel_done, telemetry_lap_id, telemetry_placeholder, telemetry_flag, timing_lap_id, lap_source, stop_offset_ms, stop_ms, driver_carried,
				(created_by IS NULL AND (telemetry_lap_id IS NOT NULL OR timing_lap_id IS NOT NULL OR telemetry_placeholder = 1)) AS telemetry_unclaimed,
				(SELECT dr.used_l FROM telemetry_pit_stops ps JOIN telemetry_dash_resets dr ON dr.team_id = ps.team_id AND dr.asset_id = ps.asset_id AND dr.pit_start_at = ps.start_at
				 WHERE ps.team_id = strategy_laps.team_id AND ps.strategy_lap_id = strategy_laps.id ORDER BY dr.at DESC LIMIT 1) AS telemetry_dash_reset_l
			 FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan' . ($withDeleted ? '' : ' AND deleted_at IS NULL') . ' ORDER BY seq',
			['plan' => $planId],
		);
		foreach ($rows as &$row) {
			$row['edit_rev'] = (int) $row['edit_rev'];
			$row['deleted'] = (int) $row['deleted'];
			$row['stop_data'] = $row['stop_data'] ? json_decode($row['stop_data'], true) : null;
			$row['entered_ms'] = $row['entered_ms'] === null ? null : (int) $row['entered_ms'];
			$row['stop_offset_ms'] = $row['stop_offset_ms'] === null ? null : (int) $row['stop_offset_ms'];
			$row['stop_ms'] = $row['stop_ms'] === null ? null : (int) $row['stop_ms'];
			$row['telemetry_unclaimed'] = (int) $row['telemetry_unclaimed'];
			$row['telemetry_placeholder'] = (int) $row['telemetry_placeholder'];
			$row['telemetry_flag'] = (int) $row['telemetry_flag'];
			$row['driver_carried'] = (int) $row['driver_carried'];
		}
		return $rows;
	}

	/**
	 * What was done at a stop, as sent by the sheet: tires fitted, tire
	 * readings, setup changes. Anything unknown or out of range is dropped.
	 * Readings arrive already converted to kPa and °C.
	 */
	private function cleanStop(mixed $stop): ?string {
		if (!is_array($stop)) {
			return null;
		}
		$out = [];
		$tires = RunSheetTires::clean(scope(), $stop['tire_set_id'] ?? null, $stop['tires'] ?? null);
		if ($tires) {
			$out['tire_set_id'] = $tires['set_id'];
			$out['tires'] = $tires['tires'];
		}
		$positions = RunSheetTires::positions(scope());
		$ranges = ['kpa' => [0, 1000], 'in_c' => [-50, 300], 'mid_c' => [-50, 300], 'out_c' => [-50, 300]];
		foreach ((array) ($stop['readings'] ?? []) as $pos => $reading) {
			$pos = strtoupper((string) $pos);
			if (!in_array($pos, $positions, true) || !is_array($reading)) {
				continue;
			}
			foreach ($ranges as $key => [$min, $max]) {
				$v = $reading[$key] ?? null;
				if (is_numeric($v) && (float) $v >= $min && (float) $v <= $max) {
					$out['readings'][$pos][$key] = round((float) $v, 2);
				}
			}
		}
		$setup = trim(mb_substr((string) ($stop['setup'] ?? ''), 0, 2000));
		if ($setup !== '') {
			$out['setup'] = $setup;
		}
		return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : null;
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

	/** Validate one lap from the browser; null if it can't be trusted. */
	private function cleanLap(array $lap, array $people): ?array {
		if (!Uuid::valid($lap['id'] ?? null)) {
			return null;
		}
		$seq = filter_var($lap['seq'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100000]]);
		$flag = (string) ($lap['flag'] ?? 'G');
		if ($seq === false || !in_array($flag, self::FLAGS, true)) {
			return null;
		}
		$driver = $lap['driver_person_id'] ?? null;
		if ($driver !== null && $driver !== '' && !isset($people[$driver])) {
			return null;
		}
		$number = function (string $key, float $max) use ($lap): ?float {
			$v = $lap[$key] ?? null;
			if ($v === null || $v === '') {
				return null;
			}
			return is_numeric($v) && (float) $v >= 0 && (float) $v <= $max ? round((float) $v, 2) : null;
		};
		$lapMs = $lap['lap_ms'] ?? null;
		$lapMs = ($lapMs === null || $lapMs === '') ? null : filter_var($lapMs, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 86_400_000]]);
		return [
			'id' => $lap['id'],
			'seq' => $seq,
			'flag' => $flag,
			'driver_person_id' => ($driver === '' ? null : $driver),
			// The form filled the driver in itself (copied from the row before): a carried copy.
			'driver_carried' => $driver !== null && $driver !== '' && !empty($lap['driver_prefilled']) ? 1 : 0,
			'lap_ms' => $lapMs === false ? null : $lapMs,
			'is_pit' => empty($lap['is_pit']) ? 0 : 1,
			'full_tank' => empty($lap['is_pit']) || empty($lap['full_tank']) ? 0 : 1,
			'fuel_save' => empty($lap['fuel_save']) ? 0 : 1,
			'excluded' => empty($lap['excluded']) ? 0 : 1,
			// Browser time the lap was typed (already on the server's clock, see strategy.js).
			'entered_ms' => is_numeric($lap['entered_ms'] ?? null) && (int) $lap['entered_ms'] > 1_500_000_000_000 ? (int) $lap['entered_ms'] : null,
			'fuel_in_car_l' => $number('fuel_in_car_l', 500),
			'fuel_added_l' => $number('fuel_added_l', 500),
			'seconds_plugged' => $number('seconds_plugged', 3600),
			'dash_fuel_used_l' => $number('dash_fuel_used_l', 500),
			'stop_data' => empty($lap['is_pit']) ? null : $this->cleanStop($lap['stop_data'] ?? null),
			'notes' => mb_substr(trim((string) ($lap['notes'] ?? '')), 0, PlannedNotes::MAX) ?: null,
			'deleted_at' => empty($lap['deleted']) ? null : Time::nowUtc(),
		];
	}
}
