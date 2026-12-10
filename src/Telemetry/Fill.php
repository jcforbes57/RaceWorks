<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Uuid;
use RaceWorks\FuelCommands;
use RaceWorks\LapDriver;
use RaceWorks\LapFlags;
use RaceWorks\PlannedNotes;
use RaceWorks\Plans;
use RaceWorks\StartGate;
use RaceWorks\Telemetry;
use RaceWorks\Timing;

/** Filling a run sheet's lap log from telemetry: each completed lap's row, its fuel readings and where a refuel goes. */
final class Fill {
	public function __construct(private Scope $s) {
	}

	/** What the run sheet's Logger data calls laps that come from telemetry. */
	public const LOGGER_SOURCE = 'Podium live';

	/**
	 * The logger's lap time (GPS timing) replaces a typed stopwatch time.
	 * Set to false to keep typed times instead.
	 */
	public const TYPED_LAP_TIME_WINS = false;

	/** Default channels podium-tap sends for the fuel count (each can be set per car). */
	public const DEFAULT_REFUELS_CHANNEL = 'calc_fuel_refuels';
	/** How far back a partial lap is looked through for the last full lap of its session: an endurance race's length, so a long repair stop followed by a counter reset still ticks its stop. */
	public const PARTIAL_SKIP_S = 21600;
	public const DEFAULT_TRUSTED_CHANNEL = 'calc_fuel_trusted';
	/**
	 * Cumulative refuels taken back with "Undo last refuel"; the refuel count itself never goes down.
	 * A fixed name, unlike the refuels channel: it is podium-tap's own counter with no per-car
	 * mapping, and a car whose refuels channel is renamed has no undo netting (undone reads as 0).
	 */
	public const DEFAULT_UNDONE_CHANNEL = 'calc_fuel_undone';

	/** Channels left out of the logger columns: clocks, not measurements. */
	public const NOT_LOGGER_CHANNELS = ['Utc', 'Interval'];

	/** Note on a row whose lap had fuel go in. */
	public const REFUEL_NOTE = 'refuel detected';
	public const PRESTART_REFUEL_NOTE = 'refuel before the start (not a stop)';

	/** Note on the lap that arrived after missed laps with a refuel among them. */
	public const REFUEL_MISSED_NOTE = 'refuel during missed laps';

	/** Whether one segment of a lap's notes is text telemetry writes (and takes out) itself, not a person's. */
	public static function isAutoNote(string $segment): bool {
		return in_array($segment, [self::REFUEL_NOTE, self::PRESTART_REFUEL_NOTE, self::REFUEL_MISSED_NOTE], true)
			|| preg_match('/^' . str_replace('%s', '\\d\\d:\\d\\d:\\d\\d', preg_quote(Telemetry::STOP_WAITING_NOTE, '/')) . '$/', $segment) === 1;
	}

	/**
	 * After a batch is stored, fill the car's run sheet with one of its laps
	 * if a sheet has telemetry fill on. $fuelOk is false for a second
	 * laptop's batches: they fill lap times, never fuel or stops.
	 *
	 * The candidate sheet is found first, then a transaction starts with
	 * locking that sheet's plan row. Lap saves take the same lock first, so
	 * a fill and a save never interleave, and every read after the lock sees
	 * the saves before it.
	 */
	public function fill(array $lap, string $assetId, bool $fuelOk): bool {
		$planId = $this->fillPlanId($assetId, $lap['end_at']);
		if ($planId === null) {
			return false;
		}
		return (bool) Telemetry::ingestTransaction($this->s, function () use ($lap, $assetId, $fuelOk, $planId) {
			$plan = $this->s->one('SELECT * FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $planId]);
			if ($plan === null || (int) $plan['telemetry_fill'] !== 1 || $plan['telemetry_from_at'] === null || $plan['telemetry_from_at'] > $lap['end_at']) {
				return false;
			}
			$car = $this->s->one(
				'SELECT id, podium_fuel_used_channel, podium_fuel_used_unit, podium_fuel_refuels_channel, podium_fuel_trusted_channel
				 FROM assets WHERE id = :id AND team_id = :team_id',
				['id' => $assetId],
			) ?? [];
			$fuel = $fuelOk ? $this->fuelReading($lap, $car) : self::NO_FUEL;
			return $this->fillStrategy($lap, $plan, $fuel);
		});
	}

	private const NO_FUEL = ['ok' => false, 'refuel' => false, 'at_line' => null, 'before' => null, 'after' => null, 'undo' => null, 'at_ms' => null, 'count' => null, 'at_sampled' => false];

	/**
	 * The car's fuel channels and unit, with the defaults for the ones left
	 * blank on the car. 'used' is null when the car has no fuel channel.
	 *
	 * @return array{used: ?string, unit: string, refuels: string, trusted: string}
	 */
	public static function fuelChannels(array $car): array {
		return [
			'used' => ($car['podium_fuel_used_channel'] ?? null) ?: null,
			'unit' => $car['podium_fuel_used_unit'] ?? 'L',
			'refuels' => ($car['podium_fuel_refuels_channel'] ?? null) ?: self::DEFAULT_REFUELS_CHANNEL,
			'trusted' => ($car['podium_fuel_trusted_channel'] ?? null) ?: self::DEFAULT_TRUSTED_CHANNEL,
		];
	}

	/**
	 * What the lap says about fuel, from podium-tap's channels on the car:
	 * the fuel-used count (litres since the last refuel), the refuel count,
	 * and the trusted flag (1 while the count has run without a break since a
	 * refuel podium-tap saw happen).
	 *
	 * - A refuel lap: the refuel count went up since the car's previous lap
	 *   (looked up by car, so a new Podium session after a logger restart
	 *   still compares with the lap before). A count going down is another
	 *   laptop's counter: nothing from this lap is trusted.
	 * - at_line: the count at the line, when trusted for the whole lap.
	 * - On a refuel lap, before: the highest count before the fill, from
	 *   this lap if the count dropped within it, else the previous lap's
	 *   last (the fill registered on the crossing), when trusted up to the
	 *   fill; after: the count at the line, when trusted at the line.
	 *
	 * - A refuel taken back (the undone count went up) nets against the
	 *   refuels: refuel and undo within the lap is no stop. More undos than
	 *   refuels returns `undo`, for FuelCommands::undoStop() to find the
	 *   stop it undid.
	 *
	 * @return array{refuel: bool, at_line: ?float, before: ?float, after: ?float, undo: ?array}
	 */
	private function fuelReading(array $lap, array $car): array {
		$ch = $car['podium_fuel_used_channel'] ?? null;
		if (!$ch) {
			return ['ok' => true] + self::NO_FUEL;
		}
		['unit' => $unit, 'refuels' => $refCh, 'trusted' => $trustCh] = self::fuelChannels($car);
		$stats = json_decode((string) $lap['stats_json'], true) ?: [];
		$used = is_array($stats[$ch] ?? null) ? $stats[$ch] : [];
		$trust = is_array($stats[$trustCh] ?? null) ? $stats[$trustCh] : [];
		$refuels = $stats[$refCh]['last'] ?? null;

		// The car's previous lap from a fuel laptop: another laptop's refuel
		// count is a different counter.
		// Partial laps never fill a row, so a refuel or undo that fell in one is
		// seen from the next full lap: when the car's latest lap is partial, compare
		// with the last full lap of the same Podium session within PARTIAL_SKIP_S
		// (the first lap of every session is partial, and a fill between sessions
		// belongs to that boundary, not to the next session's first row); otherwise
		// with the latest lap. The fill's "before" is read from the partial laps between.
		$prev = $lap['asset_id'] === null ? null : $this->s->one(
			'SELECT tl.stats_json, tl.end_at, tl.partial, tl.session_id FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id AND ts.team_id = tl.team_id
			 WHERE tl.team_id = :team_id AND tl.asset_id = :asset AND tl.end_at < :end AND tl.bridge_id = ts.fuel_bridge_id
			 ORDER BY tl.end_at DESC LIMIT 1',
			['asset' => $lap['asset_id'], 'end' => $lap['end_at']],
		);
		if ($prev !== null && (int) $prev['partial'] === 1 && $prev['session_id'] === $lap['session_id']) {
			$full = $this->s->one(
				'SELECT tl.stats_json, tl.end_at, tl.partial, tl.session_id FROM telemetry_laps tl
				 WHERE tl.team_id = :team_id AND tl.session_id = :s AND tl.end_at < :end AND tl.end_at >= DATE_SUB(:end2, INTERVAL ' . self::PARTIAL_SKIP_S . ' SECOND)
				   AND tl.bridge_id = :bridge AND tl.partial = 0 ORDER BY tl.end_at DESC LIMIT 1',
				['s' => $lap['session_id'], 'end' => $lap['end_at'], 'end2' => $lap['end_at'], 'bridge' => $lap['bridge_id']],
			);
			$prev = $full ?? $prev;
		}
		$prevStats = json_decode((string) ($prev['stats_json'] ?? ''), true) ?: [];
		$between = $prev === null ? [] : array_map(fn ($j) => json_decode((string) $j, true) ?: [], $this->s->column(
			'SELECT tl.stats_json FROM telemetry_laps tl
			 WHERE tl.team_id = :team_id AND tl.session_id = :s AND tl.end_at < :end AND tl.end_at > :prev AND tl.bridge_id = :bridge AND tl.partial = 1',
			['s' => $prev['session_id'], 'end' => $lap['end_at'], 'prev' => $prev['end_at'], 'bridge' => $lap['bridge_id']],
		));
		$prevRefuels = $prevStats[$refCh]['last'] ?? null;
		if (is_numeric($refuels) && is_numeric($prevRefuels) && (float) $refuels < (float) $prevRefuels) {
			return ['ok' => true] + self::NO_FUEL;
		}
		$undone = $stats[self::DEFAULT_UNDONE_CHANNEL]['last'] ?? null;
		// A lap from before podium-tap sent the channel counts as none undone.
		$prevUndone = $prev === null ? null : ($prevStats[self::DEFAULT_UNDONE_CHANNEL]['last'] ?? 0);
		$undoDelta = is_numeric($undone) && is_numeric($prevUndone) ? max(0.0, (float) $undone - (float) $prevUndone) : 0.0;
		$net = (is_numeric($refuels) && is_numeric($prevRefuels) ? (float) $refuels - (float) $prevRefuels : 0.0) - $undoDelta;
		$refuel = $net > 0;
		$trustedAll = is_numeric($trust['min'] ?? null) && (float) $trust['min'] === 1.0;
		$out = ['ok' => true, 'refuel' => $refuel, 'at_line' => null, 'before' => null, 'after' => null, 'undo' => null, 'at_ms' => null, 'count' => null, 'at_sampled' => false];
		if ($net < 0 && is_numeric($stats[$refCh]['first'] ?? null)) {
			$out['undo'] = ['refuels_channel' => $refCh, 'count' => (float) $stats[$refCh]['first'], 'used_channel' => $ch, 'unit' => $unit,
				'bridge_id' => $lap['bridge_id'] ?? null, 'asset_id' => $lap['asset_id'] ?? null];
		}
		if (!$refuel) {
			$out['at_line'] = $trustedAll ? Telemetry::litres($used['last'] ?? null, $unit) : null;
			return $out;
		}
		$prevTrusted = is_numeric($prevStats[$trustCh]['min'] ?? null) && (float) $prevStats[$trustCh]['min'] === 1.0;
		$beforeCandidates = [];
		if (is_numeric($prevStats[$ch]['last'] ?? null)) {
			$beforeCandidates[] = (float) $prevStats[$ch]['last'];
		}
		foreach ($between as $p) {
			// A partial lap's highest reading counts only if the count held throughout it.
			$prevTrusted = $prevTrusted && is_numeric($p[$trustCh]['min'] ?? null) && (float) $p[$trustCh]['min'] === 1.0;
			if (is_numeric($p[$ch]['max'] ?? null)) {
				$beforeCandidates[] = (float) $p[$ch]['max'];
			}
		}
		if (is_numeric($used['min'] ?? null) && is_numeric($used['first'] ?? null) && (float) $used['min'] < (float) $used['first'] && is_numeric($used['max'] ?? null)) {
			$beforeCandidates[] = (float) $used['max'];
		}
		if ($prevTrusted && (float) ($trust['first'] ?? 0) === 1.0 && $beforeCandidates) {
			$out['before'] = Telemetry::litres(max($beforeCandidates), $unit);
		}
		if ((float) ($trust['last'] ?? 0) === 1.0) {
			$out['after'] = Telemetry::litres($used['last'] ?? null, $unit);
		}
		$out['at_ms'] = $this->refuelAtMs($lap, $prev, $refCh, (float) $prevRefuels, $sampled);
		$out['at_sampled'] = $sampled;
		$out['count'] = is_numeric($refuels) ? (int) $refuels : null;
		return $out;
	}

	/**
	 * When the refuel count went up: the first stored sample of the car after
	 * the previous lap whose count is past that lap's, else the middle of
	 * this lap (the samples are thinned and may have gaps).
	 */
	private function refuelAtMs(array $lap, ?array $prev, string $refCh, float $prevRefuels, ?bool &$sampled = null): int {
		$sampled = false;
		$endMs = Telemetry::dtToMs($lap['end_at']);
		$from = $prev['end_at'] ?? $lap['start_at'];
		if ($from !== null && $lap['asset_id'] !== null) {
			$at = $this->s->value(
				'SELECT s.at FROM telemetry_samples s JOIN telemetry_sessions ts ON ts.id = s.session_id AND ts.team_id = s.team_id
				 WHERE s.team_id = :team_id AND ts.asset_id = :asset AND s.at > :from AND s.at <= :end
				   AND CAST(JSON_UNQUOTE(JSON_EXTRACT(s.data_json, :path)) AS DECIMAL(12,3)) > :prev
				 ORDER BY s.at LIMIT 1',
				['asset' => $lap['asset_id'], 'from' => $from, 'end' => $lap['end_at'], 'path' => '$."' . str_replace('"', '', $refCh) . '"', 'prev' => $prevRefuels],
			);
			if ($at !== null) {
				$sampled = true;
				return Telemetry::dtToMs((string) $at);
			}
		}
		if ($lap['start_at'] !== null) {
			return intdiv(Telemetry::dtToMs($lap['start_at']) + $endMs, 2);
		}
		return $lap['lap_ms'] !== null ? $endMs - intdiv((int) $lap['lap_ms'], 2) : $endMs;
	}

	/**
	 * The car's run sheet with fill on that this lap belongs to, if any
	 * ($source 'telemetry', or 'timing' for official laps): the most recently
	 * switched on, among sheets whose event's dates cover the lap (and, with $eventId, of that event). Read without locks (fill() locks and re-checks the
	 * one it picks): locking through this join would also lock the team,
	 * event and track rows, which two cars of one team need at once.
	 */
	public function fillPlanId(string $assetId, string $endAt, string $source = 'telemetry', ?string $eventId = null): ?string {
		$source = $source === 'timing' ? 'timing' : 'telemetry';
		$candidates = $this->s->all(
			'SELECT sp.id, e.start_date AS event_start, e.end_date AS event_end, COALESCE(t.timezone, tm.timezone) AS event_zone
			 FROM strategy_plans sp
			 JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 JOIN events e ON e.id = sp.event_id AND e.team_id = sp.team_id
			 LEFT JOIN tracks t ON t.id = e.track_id AND t.team_id = e.team_id
			 JOIN teams tm ON tm.id = sp.team_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.' . $source . '_fill = 1
			 AND sp.' . $source . '_from_at IS NOT NULL AND sp.' . $source . '_from_at <= :end
			 ' . ($eventId === null ? '' : 'AND sp.event_id = :event') . '
			 ORDER BY sp.' . $source . '_from_at DESC',
			['asset' => $assetId, 'end' => $endAt] + ($eventId === null ? [] : ['event' => $eventId]),
		);
		foreach ($candidates as $c) {
			if (self::eventCovers(['start_date' => $c['event_start'], 'end_date' => $c['event_end']], (string) $c['event_zone'], $endAt)) {
				return $c['id'];
			}
		}
		return null;
	}

	/**
	 * Whether a moment (UTC) falls within an event's dates, in the event's
	 * time zone, with a day's grace either side for overnight testing and
	 * travel days entered tight.
	 */
	public static function eventCovers(array $event, string $zone, string $utc): bool {
		try {
			$tz = new \DateTimeZone($zone !== '' ? $zone : 'UTC');
		} catch (\Exception) {
			$tz = new \DateTimeZone('UTC');
		}
		$day = (new \DateTimeImmutable($utc, new \DateTimeZone('UTC')))->setTimezone($tz)->format('Y-m-d');
		$from = (new \DateTimeImmutable((string) $event['start_date']))->modify('-1 day')->format('Y-m-d');
		$to = (new \DateTimeImmutable((string) $event['end_date']))->modify('+1 day')->format('Y-m-d');
		return $day >= $from && $day <= $to;
	}

	/**
	 * Put a completed telemetry lap into the run sheet's lap log.
	 *
	 * On a sheet filling from official timing, a lap goes on the row of the
	 * crossing it is paired with, and waits (or stays off) while it has none
	 * (officialPlace()). Otherwise telemetry laps go to log rows in order:
	 * each one takes the first row after the last row it filled (or after
	 * telemetry_seq_base when nothing is filled yet), one row further per lap
	 * the bridge missed. If no row is waiting, one is added, with blank rows
	 * before it for the missed laps.
	 * Telemetry writes the lap time, Dash used and when the car crossed the
	 * line; anything else typed is kept.
	 *
	 * A refuel lap is ticked as the stop (telemetry_pit), with Dash used from
	 * before the fill and both readings kept; reconcile() then moves it to
	 * the crew's in-lap if they ticked one.
	 *
	 * @param array{refuel: bool, at_line: ?float, before: ?float, after: ?float, undo: ?array} $fuel
	 */
	public function fillStrategy(array $lap, array $plan, array $fuel): bool {
		if ((int) $lap['partial'] === 1) {
			return false;
		}
		// The plan row is locked: lap saves for this sheet wait for this fill.
		$linked = $this->s->one('SELECT * FROM strategy_laps WHERE team_id = :team_id AND telemetry_lap_id = :lap', ['lap' => $lap['id']]);
		if ($linked !== null) {
			// Filled before from another laptop's copy: now add the fuel.
			if (!$fuel['ok'] || (int) $linked['telemetry_fuel_done'] === 1 || $linked['deleted_at'] !== null) {
				return false;
			}
			$pace = $linked['flag'] === 'P';
			$here = $this->refuelHere($fuel, $lap, $plan, $linked, $pace);
			$values = self::fuelValues($here ? $fuel : ['refuel' => false] + $fuel, $linked, (int) $lap['laps_skipped'], $pace);
			Telemetry::write($this->s, 'strategy_laps', $linked['id'], $values);
			if (!empty($values['is_pit']) && (int) $linked['is_pit'] === 0) {
				LapDriver::pitTicked($this->s, $linked['id']);
			}
			$this->keepRefuel($fuel, $lap, $plan, $here, $pace, $linked['id']);
			$fuel['undo'] === null || FuelCommands::undoStop($this->s, $plan['id'], (int) $linked['seq'], $fuel['undo']);
			Telemetry::reconcile($this->s, $plan['id']);
			Plans::touch($this->s, $plan['id']);
			return true;
		}
		$gate = new StartGate($this->s);
		if ($gate->held($plan, $lap)) {
			return false;
		}
		// A lap from before the session's start (the grid, formation or a pace
		// lap) fills a pace row (flag P) ahead of lap 1: it burns fuel and wears
		// the car, but isn't a race lap. After a known start, laps are race laps
		// even when the row before is a pace row.
		$preStart = $gate->preStart($plan, $lap) !== null;
		$started = !$preStart && $gate->start($plan, $lap) !== null;
		$rows = $this->s->all(
			'SELECT * FROM strategy_laps WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL ORDER BY seq',
			['plan' => $plan['id']],
		);
		$lastFilled = 0;
		$maxSeq = 0;
		foreach ($rows as $r) {
			$maxSeq = max($maxSeq, (int) $r['seq']);
			if ($r['telemetry_lap_id'] !== null) {
				$lastFilled = max($lastFilled, (int) $r['seq']);
			}
		}
		// Laps the bridge missed take blank rows; those from before the start are pace rows.
		$missed = (int) $lap['laps_skipped'];
		$missedPre = $preStart ? $missed : $gate->missedBefore($plan, $lap);
		$next = max($lastFilled, (int) $plan['telemetry_seq_base']) + 1;
		$firstSeq = $next + $missed;
		$target = null;
		// Official timing already filled this lap (paired by when it crossed the line): that row.
		$official = $this->s->value('SELECT id FROM timing_laps WHERE team_id = :team_id AND telemetry_lap_id = :lap', ['lap' => $lap['id']]);
		if ($official !== null) {
			foreach ($rows as $r) {
				if ($r['timing_lap_id'] === $official && $r['telemetry_lap_id'] === null) {
					$target = $r;
				}
			}
		}
		$place = $target === null && !$preStart ? $this->officialPlace($plan, $lap, $official) : 'fill';
		if ($place === 'wait' || $place === 'leave') {
			$this->keepOffSheetRefuel($fuel, $lap, $plan);
			return false;
		}
		if ($place === 'quiet') {
			// Official timing has no crossing for it: on from the last row with a crossing, official or telemetry.
			foreach ($rows as $r) {
				if ($r['timing_lap_id'] !== null) {
					$lastFilled = max($lastFilled, (int) $r['seq']);
				}
			}
			$next = max($lastFilled, (int) $plan['telemetry_seq_base']) + 1;
			$firstSeq = $next + $missed;
		}
		foreach ($target === null ? $rows : [] as $r) {
			if ($r['telemetry_lap_id'] === null && (int) $r['seq'] >= $firstSeq) {
				$target = $r;
				break;
			}
		}
		$placeFrom = $maxSeq + 1;
		if ($preStart && $target !== null && $target['flag'] !== 'P') {
			// A row the crew typed for a race lap: the pre-start lap goes in ahead of it.
			$this->s->execute(
				'UPDATE strategy_laps SET seq = seq + :n WHERE team_id = :team_id AND plan_id = :plan AND deleted_at IS NULL AND seq >= :from',
				['n' => $missed + 1, 'plan' => $plan['id'], 'from' => $next],
			);
			[$target, $placeFrom] = [null, $next];
		}
		$seq = $target !== null ? (int) $target['seq'] : max($placeFrom, $firstSeq);
		$before = null;
		foreach ($rows as $r) {
			if ((int) $r['seq'] < $seq && ($before === null || (int) $r['seq'] > (int) $before['seq'])) {
				$before = $r;
			}
		}

		$pace = $preStart || ($target['flag'] ?? null) === 'P';
		$here = $this->refuelHere($fuel, $lap, $plan, $target, $pace);
		$values = Telemetry::lapTimeValues($target, $lap['lap_ms']) + [
			'entered_ms' => $target['entered_ms'] ?? Telemetry::dtToMs($lap['end_at']),
			'telemetry_lap_id' => $lap['id'],
		] + ($fuel['ok'] ? self::fuelValues($here ? $fuel : ['refuel' => false] + $fuel, $target ?? [], $missed, $pace) : []);
		// Race control's flags over the lap win over the sheet's flag, as the
		// logger's lap time does (Race Monitor's first, the FT200's where it has
		// none: LapFlags); a pace lap the crew marked stays one.
		$raceFlag = $lap['start_at'] === null ? null
			: (new LapFlags($this->s))->forLap($plan, $lap['session_id'], Telemetry::dtToMs($lap['start_at']), Telemetry::dtToMs($lap['end_at']));
		if ($preStart) {
			// Marked as telemetry's flag, so a save from a browser whose flag buttons were on G keeps P.
			$values += ['flag' => 'P', 'telemetry_flag' => 1];
		} elseif ($raceFlag !== null && ($target['flag'] ?? null) !== 'P') {
			$values += ['flag' => $raceFlag, 'telemetry_flag' => 1];
		}
		$rowId = $target['id'] ?? Uuid::v7();
		if ($target !== null) {
			Telemetry::write($this->s, 'strategy_laps', $target['id'], $values);
			if (!empty($values['is_pit']) && (int) ($target['is_pit'] ?? 0) === 0) {
				LapDriver::pitTicked($this->s, $target['id']);
			}
		} else {
			$flag = $before['flag'] ?? 'G';
			$flag = $started && $flag === 'P' ? 'G' : $flag;
			for ($blank = $placeFrom; $blank < $seq; $blank++) {
				$pace = $blank - $next < $missedPre;
				PlannedNotes::insertLap($this->s, ['plan_id' => $plan['id'], 'seq' => $blank, 'flag' => $pace ? 'P' : $flag, 'telemetry_placeholder' => 1]
					+ LapDriver::newRowValues($this->s, $plan['id'], $blank) + ($pace ? ['telemetry_flag' => 1] : []), false);
			}
			PlannedNotes::insertLap($this->s, $values + ['id' => $rowId, 'plan_id' => $plan['id'], 'seq' => $seq, 'flag' => $flag]
				+ LapDriver::newRowValues($this->s, $plan['id'], $seq, !empty($values['is_pit'])), false);
		}
		$this->keepRefuel($fuel, $lap, $plan, $here, $pace, $rowId);
		$fuel['undo'] === null || FuelCommands::undoStop($this->s, $plan['id'], $seq, $fuel['undo']);
		Telemetry::reconcile($this->s, $plan['id']);
		Plans::touch($this->s, $plan['id']);
		\RaceWorks\Controllers\StrategyController::syncTrackSession($this->s, $plan, false);
		return true;
	}

	/** A refuel this lap found that is a race stop the sheet can place (a refuel during missed laps or on a pace row isn't). */
	private static function placeableRefuel(array $fuel, array $lap, bool $pace): bool {
		return $fuel['ok'] && $fuel['refuel'] && !$pace && (int) $lap['laps_skipped'] === 0 && $fuel['at_ms'] !== null && $lap['asset_id'] !== null;
	}

	/**
	 * Whether the refuel this lap found goes on the row the lap fills ($row,
	 * null for a new row at the end): true when the row's lap holds the
	 * refuel's time (stopRowIndex), or there is no refuel to place. The
	 * refuel's time becomes the start of the bridge's pit_stop for it, when
	 * that came first, so both put the stop on the same lap.
	 */
	private function refuelHere(array &$fuel, array $lap, array $plan, ?array $row, bool $pace): bool {
		if (!self::placeableRefuel($fuel, $lap, $pace)) {
			return true;
		}
		$bridge = (new PitStops($this->s))->bridgeStop($lap['asset_id'], $fuel['at_ms']);
		$fuel['at_ms'] = $bridge === null ? $fuel['at_ms'] : Telemetry::dtToMs((string) $bridge['start_at']);
		$lapEnd = Telemetry::dtToMs($lap['end_at']);
		$crossings = [];
		$filled = null;
		foreach ((new PitStops($this->s))->stopRows($plan['id'], $lap['asset_id']) as $r) {
			if ($row !== null && $r['id'] === $row['id']) {
				$filled = count($crossings);
				$crossings[] = $r['tm_crossed_at'] !== null ? $r['crossing_ms'] : $lapEnd;
			} else {
				$crossings[] = $r['crossing_ms'];
			}
		}
		if ($filled === null) {
			$filled = count($crossings);
			$crossings[] = $lapEnd;
		}
		return Telemetry::stopRowIndex($crossings, $fuel['at_ms']) === $filled;
	}

	/**
	 * A refuel found by a lap not on the sheet (waiting, or left off) is still
	 * a stop when a stored sample shows when the count went up, before any
	 * hole the lap ended in: kept, for applyPitStops() to put on the lap
	 * holding its time, whatever laps the bridge missed after it. A time
	 * guessed from the middle of the lap isn't kept.
	 */
	private function keepOffSheetRefuel(array $fuel, array $lap, array $plan): void {
		if ($fuel['ok'] && $fuel['refuel'] && $fuel['at_sampled'] && $lap['asset_id'] !== null) {
			$bridge = (new PitStops($this->s))->bridgeStop($lap['asset_id'], $fuel['at_ms']);
			$fuel['at_ms'] = $bridge === null ? $fuel['at_ms'] : Telemetry::dtToMs((string) $bridge['start_at']);
			(new PitStops($this->s))->recordRefuel($lap, $fuel, $plan, null);
		}
	}

	/** After the row is written: a placeable refuel is kept as a stop, to be put on its lap by applyPitStops() unless it went on this row ($rowId). */
	private function keepRefuel(array $fuel, array $lap, array $plan, bool $here, bool $pace, string $rowId): void {
		if (self::placeableRefuel($fuel, $lap, $pace)) {
			(new PitStops($this->s))->recordRefuel($lap, $fuel, $plan, $here ? $rowId : null);
		}
	}

	/**
	 * Where a telemetry lap goes that official timing hasn't paired, on a
	 * sheet following a Race Monitor race and filling from official timing
	 * (Timing::unpairedPlan): 'quiet' (the next row after the last row with a
	 * crossing, official or telemetry), 'wait' or 'leave' (not on the sheet).
	 * 'fill' for any other lap: the next row in order. Laps not on the sheet
	 * are tried again with each batch and each official lap
	 * (releaseHeldForAsset), and pair when their crossing comes.
	 */
	private function officialPlace(array $plan, array $lap, ?string $officialId): string {
		if ($officialId !== null || (int) $plan['timing_fill'] !== 1 || $lap['asset_id'] === null || (new Telemetry($this->s))->holdingPlans($lap['asset_id'], $plan['id']) === []) {
			return 'fill';
		}
		$how = (new Timing($this->s))->unpaired($lap);
		return $how === 'fill' ? 'quiet' : $how;
	}

	/**
	 * The fuel a lap puts on its row: the counter at the line
	 * (telemetry_fuel_used_l, always), Dash used where blank, and on a refuel
	 * lap the stop. The stop is ticked as telemetry's (telemetry_pit) unless
	 * the crew already ticked this row, which stays theirs. Not "full tank":
	 * with Fuel added blank the sheet assumes a full fill anyway, and typed
	 * litres take over when entered. A refuel during laps telemetry missed
	 * can't be placed, so nothing is ticked and the arriving lap says so.
	 *
	 * @param array{ok: bool, refuel: bool, at_line: ?float, before: ?float, after: ?float} $fuel
	 */
	private static function fuelValues(array $fuel, array $row, int $lapsSkipped, bool $pace = false): array {
		// The counter itself is always kept, so a typed Used dash can be paired with it.
		$values = ['telemetry_fuel_done' => 1, 'telemetry_fuel_used_l' => $fuel['at_line']];
		$notes = $row['notes'] ?? null;
		if (!$fuel['refuel']) {
			$values['dash_fuel_used_l'] = $row['dash_fuel_used_l'] ?? $fuel['at_line'];
			return Telemetry::dashSource($values, $row, Telemetry::DASH_TELEMETRY);
		}
		if ($lapsSkipped > 0) {
			$values['notes'] = $notes ?? self::REFUEL_MISSED_NOTE;
			return $values;
		}
		$values = Telemetry::dashSource($values + ['dash_fuel_used_l' => $row['dash_fuel_used_l'] ?? $fuel['before']], $row, Telemetry::DASH_TELEMETRY);
		$values['notes'] = $notes ?? self::REFUEL_NOTE;
		$values['telemetry_fuel_before_l'] = $fuel['before'];
		$values['telemetry_fuel_after_l'] = $fuel['after'];
		// Fuel put in on a pace row (a top-off on the grid) is not a race stop: its
		// readings are kept, and the next lap's Dash used counts from the fill.
		if ($pace) {
			$values['notes'] = $notes ?? self::PRESTART_REFUEL_NOTE;
			return $values;
		}
		if ((int) ($row['is_pit'] ?? 0) === 0) {
			$values['telemetry_pit'] = 1;
			$values['is_pit'] = 1;
			$values['full_tank'] = 0;
		}
		return $values;
	}
}
