<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\Fill;
use RaceWorks\Telemetry\Keys;
use RaceWorks\Telemetry\LapRows;
use RaceWorks\Telemetry\PitStops;

/**
 * Live telemetry from Podium, as sent by the podium-tap bridge.
 *
 * A batch is {"v": 1, "batch_id", "sent_utc", "event_device_id", "items": [...]}
 * where each item is a "session" (device, event and channel list), a "sample"
 * (every channel at one instant) or a "lap" (one completed lap with its time,
 * fuel readings and per-channel stats). The bridge re-sends a batch until it
 * gets a 2xx, so every write here is safe to repeat: sessions are keyed by
 * Podium's event-device id, laps by the time they ended, samples by their time.
 *
 * Completed laps also fill the strategy lap log when the car's plan has
 * the Telemetry light switched on (see fillStrategy()).
 */
final class Telemetry {
	public const MAX_ITEMS = 20000;
	/** Samples closer together than this to the last one kept are dropped (~1 Hz). */
	public const SAMPLE_GAP_MS = 900;

	public function __construct(private Scope $s) {
	}

	// ── Keys (Telemetry\Keys) ─────────────────────────────────────────────────

	public static function newKey(): string {
		return Keys::newKey();
	}

	public static function keyHash(string $raw): string {
		return Keys::keyHash($raw);
	}

	public static function keyFor(Db $db, ?string $raw): ?array {
		return Keys::keyFor($db, $raw);
	}

	public static function decodeBody(string $body, ?string $encoding, int $maxBytes = 10_000_000): ?array {
		return Keys::decodeBody($body, $encoding, $maxBytes);
	}

	// ── Ingest ────────────────────────────────────────────────────────────────

	/**
	 * Store one batch. Malformed batches throw \InvalidArgumentException;
	 * malformed items inside a good batch are skipped and counted as ignored.
	 *
	 * @return array{samples: int, samples_dropped: int, flags: int, laps: int, filled: int, ignored: int}
	 */
	public function ingest(array $batch): array {
		$edId = $batch['event_device_id'] ?? null;
		$items = $batch['items'] ?? null;
		if (!is_string($edId) || !preg_match('/^[A-Za-z0-9-]{1,64}$/', $edId) || !is_array($items) || !array_is_list($items)) {
			throw new \InvalidArgumentException('A batch needs event_device_id and a list of items.');
		}
		if (count($items) > self::MAX_ITEMS) {
			throw new \InvalidArgumentException('At most ' . self::MAX_ITEMS . ' items per batch.');
		}
		// A batch that doesn't name its podium-tap install counts as one more
		// install ('') rather than whichever one the session follows.
		$bridge = is_string($batch['bridge_id'] ?? null) && preg_match('/^[A-Za-z0-9._:-]{1,64}$/', $batch['bridge_id']) ? $batch['bridge_id'] : '';
		$counts = ['samples' => 0, 'samples_dropped' => 0, 'flags' => 0, 'laps' => 0, 'filled' => 0, 'pit_stops' => 0, 'dash_resets' => 0, 'ignored' => 0];

		// First the batch itself (session, samples, laps) in one transaction;
		// then each lap fills the run sheet in a transaction of its own that
		// starts by locking the sheet (fill()).
		$fills = [];
		$sessionAsset = null;
		$pitAssets = [];
		self::ingestTransaction($this->s, function () use ($edId, $items, $bridge, &$counts, &$fills, &$sessionAsset, &$pitAssets) {
			$sessionItem = null;
			foreach ($items as $item) {
				if (is_array($item) && ($item['kind'] ?? null) === 'session') {
					$sessionItem = $item;
				}
			}
			$session = $this->session($edId, $sessionItem);
			$fuelFromThisBridge = $this->pinBridge($session, $bridge);
			$sessionAsset = $session['asset_id'];
			$lastSampleMs = $this->lastSampleMs($session['id']);
			$seenMs = null;
			// A press during a stop comes just before its pit_stop item: resets go after the batch's stops.
			$resets = [];

			foreach ($items as $item) {
				$kind = is_array($item) ? ($item['kind'] ?? null) : null;
				if ($kind === 'sample') {
					$utc = Convert::utcMs($item['utc'] ?? null);
					$data = $item['data'] ?? null;
					if ($utc === null || !is_array($data)) {
						$counts['ignored']++;
						continue;
					}
					$seenMs = max($seenMs ?? $utc, $utc);
					if ($lastSampleMs !== null && $utc - $lastSampleMs < self::SAMPLE_GAP_MS) {
						$counts['samples_dropped']++;
						continue;
					}
					// Text that isn't UTF-8 is stored with U+FFFD in its place, never as an empty row.
					$counts['samples'] += $this->s->execute(
						'INSERT IGNORE INTO telemetry_samples (session_id, at, team_id, data_json) VALUES (:session, :at, :team_id, :data)',
						['session' => $session['id'], 'at' => self::dt($utc),
							'data' => json_encode($data, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR)],
					);
					$lastSampleMs = $utc;
				} elseif ($kind === 'flag') {
					if (!$this->flag($session, $item)) {
						$counts['ignored']++;
						continue;
					}
					$counts['flags']++;
				} elseif ($kind === 'lap') {
					$lap = $this->lap($session, $item, $bridge, $fuelFromThisBridge);
					if ($lap === null) {
						$counts['ignored']++;
						continue;
					}
					$counts['laps']++;
					if (!empty($lap['is_new'])) {
						// Pair it with official timing's lap for the same crossing.
						(new Timing($this->s))->matchTelemetryLap($lap);
					}
					$seenMs = max($seenMs ?? 0, Convert::utcMs($item['end_utc']));
					if ($session['asset_id'] !== null) {
						$fills[] = [$lap, $session['asset_id'], $fuelFromThisBridge];
					}
				} elseif ($kind === 'pit_stop') {
					if (!$this->pitStop($session, $item, $bridge)) {
						$counts['ignored']++;
						continue;
					}
					$counts['pit_stops']++;
					$pitAssets[$session['asset_id']] = true;
				} elseif ($kind === 'dash_reset') {
					$resets[] = $item;
				} elseif ($kind !== 'session') {
					$counts['ignored']++;
				}
			}
			foreach ($resets as $item) {
				$counts[$this->dashReset($session, $item) ? 'dash_resets' : 'ignored']++;
			}
			if ($seenMs !== null) {
				$this->s->execute(
					'UPDATE telemetry_sessions SET last_seen_at = GREATEST(COALESCE(last_seen_at, :at), :at) WHERE id = :id AND team_id = :team_id',
					['id' => $session['id'], 'at' => self::dt($seenMs)],
				);
			}
		});
		// Laps held for a race's official lap 1 go first when they can be decided now (lap 1 is in, or the wait is over): any batch checks.
		// The batch's own laps are stored by now, so the release fills them with the held ones, in order, in one locked transaction:
		// lap 1 arriving between the two can't put rows out of order.
		$released = [];
		foreach (array_unique(array_filter([...array_column($fills, 1), $sessionAsset])) as $assetId) {
			$releasedNow = $this->releaseHeldForAsset($assetId);
			if ($releasedNow) {
				// Released laps are new rows a stored pit stop may belong on.
				$pitAssets[$assetId] = true;
			}
			$released = array_merge($released, $releasedNow);
		}
		$counts['filled'] += count(array_intersect($released, array_column(array_column($fills, 0), 'id')));
		foreach ($fills as [$lap, $assetId, $fuelOk]) {
			if (in_array($lap['id'], $released, true)) {
				continue;
			}
			if ($this->fill($lap, $assetId, $fuelOk)) {
				$counts['filled']++;
			}
			$pitAssets[$assetId] = true;
		}
		// After the laps, so a stop the refuel count already ticked is seen as ticked.
		foreach (array_keys($pitAssets) as $assetId) {
			$this->applyPitStops((string) $assetId);
		}
		return $counts;
	}

	/**
	 * Telemetry laps of the car not on a run sheet yet that the green gate may
	 * have held: from half an hour before the sheet's scheduled green (or its
	 * fill switch-on, if later), oldest first.
	 *
	 * @return list<array>
	 */
	private function pendingLaps(array $plan, string $assetId): array {
		$from = max((new StartGate($this->s))->pendingFrom($plan), $plan['telemetry_from_at'] ? self::dtToMs((string) $plan['telemetry_from_at']) : 0);
		// Left out: a race lap no crossing paired with that official timing has crossed well past (Timing::unpairedPlan's
		// 'leave' with margin for the clock offset), as nothing can still place it. Paired laps stay, to fill when their row comes.
		$left = (int) $plan['timing_fill'] !== 1 ? '' : '
				AND NOT (NOT EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.telemetry_lap_id = tl.id)
					AND EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.asset_id = tl.asset_id AND x.crossed_at > tl.end_at + INTERVAL ' . self::LEFT_MARGIN_S . ' SECOND)
					AND EXISTS (SELECT 1 FROM timing_laps x WHERE x.team_id = tl.team_id AND x.asset_id = tl.asset_id
						AND x.crossed_at BETWEEN tl.end_at - INTERVAL ' . intdiv(Timing::OFFICIAL_LIVE_MS, 1000) . ' SECOND AND tl.end_at))';
		// The newest PENDING_MAX, oldest first: laps that can't be placed yet don't keep new ones from filling.
		return array_reverse($this->s->all(
			'SELECT tl.*, ts.fuel_bridge_id FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id AND ts.team_id = tl.team_id
			 WHERE tl.team_id = :team_id AND tl.asset_id = :asset AND tl.partial = 0 AND tl.end_at >= :from
				AND NOT EXISTS (SELECT 1 FROM strategy_laps sl WHERE sl.team_id = tl.team_id AND sl.telemetry_lap_id = tl.id)' . $left . '
			 ORDER BY tl.end_at DESC LIMIT ' . self::PENDING_MAX,
			['asset' => $assetId, 'from' => self::dt($from)],
		));
	}

	/** How far past a lap's end (s) official timing's crossing shows it has gone past the lap, whatever the clock offset. */
	private const LEFT_MARGIN_S = 60;
	/** The most laps one batch re-tries. */
	public const PENDING_MAX = 60;

	/**
	 * Sheets of the car (fill on, following official timing: a Race Monitor
	 * race or a Red Mist event) while their planned session is on
	 * (Timing::sessionWindowMs()). Ends at the planned end, not the next sheet: laps must never wait for an official lap 1
	 * indefinitely, and by then lap 1 has come or never will. The end instant
	 * itself still holds (>=), unlike sessionWindowMs()'s half-open end.
	 */
	public function holdingPlans(string $assetId, ?string $planId = null): array {
		return $this->s->all(
			"SELECT sp.* FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id JOIN events e ON e.id = sp.event_id AND e.team_id = sp.team_id
			 WHERE sp.team_id = :team_id AND en.asset_id = :asset AND sp.telemetry_fill = 1 AND ((e.race_monitor_race IS NOT NULL AND e.race_monitor_race <> '') OR e.redmist_event > 0)
				AND sp.race_start_at IS NOT NULL AND sp.race_start_at <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL " . intdiv(Timing::SESSION_MARGIN_MS, 1000) . " SECOND)
				AND DATE_ADD(sp.race_start_at, INTERVAL (sp.race_length_ms DIV 1000) + " . intdiv(Timing::SESSION_MARGIN_MS, 1000) . " SECOND) >= UTC_TIMESTAMP()"
				. ($planId === null ? '' : ' AND sp.id = :plan'),
			['asset' => $assetId] + ($planId === null ? [] : ['plan' => $planId]),
		);
	}

	/**
	 * Decide the laps the start gate held for this car, now that something may
	 * have changed (lap 1 came, the wait ran out, or more of the batch is in):
	 * in order, as they would have filled. Per sheet, in one transaction that
	 * starts by locking the plan row, as fill() does, so no lap fills between.
	 */
	public function releaseHeldForAsset(string $assetId, ?string $planId = null): array {
		$filled = [];
		foreach ($this->holdingPlans($assetId, $planId) as $plan) {
			// Nothing waiting: no lock, no re-judging.
			if ($this->pendingLaps($plan, $assetId) === []) {
				continue;
			}
			$filled = array_merge($filled, self::ingestTransaction($this->s, function () use ($plan, $assetId) {
				$locked = $this->s->one('SELECT * FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $plan['id']]);
				$ids = [];
				foreach ($locked === null ? [] : $this->pendingLaps($locked, $assetId) as $lap) {
					if ($this->fill($lap, $assetId, $lap['bridge_id'] === $lap['fuel_bridge_id'])) {
						$ids[] = $lap['id'];
					}
				}
				return $ids;
			}));
		}
		return $filled;
	}

	/**
	 * Run $fn in the transaction a batch is stored in: READ COMMITTED, so its
	 * reads see what was committed meanwhile.
	 *
	 * MySQL refuses writes under READ COMMITTED when the binary log is on in
	 * STATEMENT format; then it stays REPEATABLE READ. Filling the run sheet
	 * is correct either way: it runs in its own transaction that starts by
	 * locking the plan row, so its reads (and REPEATABLE READ's snapshot,
	 * taken at the first plain read) come after every lap save before it.
	 */
	public static function ingestTransaction(Scope $s, callable $fn): mixed {
		$pdo = $s->db()->pdo();
		if (!$pdo->inTransaction() && self::readCommittedOk($s)) {
			$pdo->exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
		}
		return $s->transaction($fn);
	}

	private static ?bool $readCommittedOk = null;

	private static function readCommittedOk(Scope $s): bool {
		if (self::$readCommittedOk === null) {
			$vars = $s->db()->one('SELECT @@log_bin AS log_bin, @@binlog_format AS binlog_format');
			self::$readCommittedOk = self::readCommittedSafe((string) ($vars['log_bin'] ?? '0'), (string) ($vars['binlog_format'] ?? ''));
		}
		return self::$readCommittedOk;
	}

	/**
	 * Whether READ COMMITTED can write with this binary log setting. MIXED is
	 * fine: MySQL logs those statements row-based by itself.
	 */
	public static function readCommittedSafe(string $logBin, string $binlogFormat): bool {
		return !in_array(strtoupper($logBin), ['1', 'ON'], true) || strtoupper($binlogFormat) !== 'STATEMENT';
	}

	/**
	 * The podium-tap install whose fuel counts this session uses: the first
	 * one seen (claimed with a conditional UPDATE, so two laptops starting at
	 * once can't both win). Returns whether this batch's install is it;
	 * another one (a second laptop following the same car) is noted for the
	 * status line.
	 */
	private function pinBridge(array &$session, string $bridge): bool {
		if ($session['fuel_bridge_id'] === null) {
			$this->s->execute('UPDATE telemetry_sessions SET fuel_bridge_id = :b WHERE id = :id AND team_id = :team_id AND fuel_bridge_id IS NULL',
				['id' => $session['id'], 'b' => $bridge]);
			$session['fuel_bridge_id'] = $this->s->value('SELECT fuel_bridge_id FROM telemetry_sessions WHERE id = :id AND team_id = :team_id', ['id' => $session['id']]);
		}
		if ($session['fuel_bridge_id'] === $bridge) {
			return true;
		}
		$this->s->execute('UPDATE telemetry_sessions SET other_bridge_at = :now WHERE id = :id AND team_id = :team_id',
			['id' => $session['id'], 'now' => self::dt((int) floor(microtime(true) * 1000))]);
		return false;
	}

	/** Find or create the session row, applying a session item's details when there is one. */
	private function session(string $edId, ?array $item): array {
		$row = $this->s->one('SELECT * FROM telemetry_sessions WHERE team_id = :team_id AND podium_event_device_id = :ed', ['ed' => $edId]);
		$data = [];
		if ($item !== null) {
			$device = is_array($item['device'] ?? null) ? $item['device'] : [];
			$event = is_array($item['event'] ?? null) ? $item['event'] : [];
			$data = [
				'podium_device_id' => Convert::str($device['id'] ?? null, 64),
				'podium_streaming_key' => Convert::str($device['streamingKey'] ?? null, 64),
				'device_name' => Convert::str($device['name'] ?? null, 120),
				'event_name' => Convert::str($event['name'] ?? null, 160),
				'channels_json' => is_array($item['channels'] ?? null) ? json_encode($item['channels'], JSON_UNESCAPED_SLASHES) : null,
				'started_at' => Convert::isoToDt($item['start_time'] ?? null),
			];
		}
		if ($row === null) {
			$id = $this->s->insert('telemetry_sessions', $data + ['podium_event_device_id' => $edId], false);
			$row = $this->s->find('telemetry_sessions', $id);
		} elseif ($data) {
			$this->s->update('telemetry_sessions', $row['id'], $data, false);
			$row = array_merge($row, $data);
		}
		// Link to the car every time, so setting a car's Podium device later
		// (or moving the logger to another car) takes effect on the next batch.
		$assetId = $this->assetFor($row['podium_device_id'], $row['podium_streaming_key']);
		if ($assetId !== $row['asset_id'] && ($assetId !== null || $item !== null)) {
			$this->s->update('telemetry_sessions', $row['id'], ['asset_id' => $assetId], false);
			$row['asset_id'] = $assetId;
		}
		return $row;
	}

	private function assetFor(?string $deviceId, ?string $streamingKey): ?string {
		$candidates = array_values(array_filter([$deviceId, $streamingKey], fn ($v) => $v !== null && $v !== ''));
		if (!$candidates) {
			return null;
		}
		// Device id first: when the id and the streaming key match two
		// different cars, the id is the one Podium can't reuse.
		return $this->s->value(
			'SELECT id FROM assets WHERE team_id = :team_id AND podium_device IN (:a, :b) ORDER BY podium_device = :a DESC LIMIT 1',
			['a' => $candidates[0], 'b' => $candidates[1] ?? $candidates[0]],
		);
	}

	private function lastSampleMs(string $sessionId): ?int {
		$at = $this->s->value('SELECT MAX(at) FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s', ['s' => $sessionId]);
		return $at === null ? null : self::dtToMs((string) $at);
	}

	/** How a flag period is shown; see migration 021. */
	public const FLAG_LEVELS = ['green', 'yellow', 'purple', 'red', 'black', 'white', 'checkered', 'blue', 'warn', 'info', 'none'];

	/** The FT200's own levels that are not a flag name in config/flags.json: they never make a lap a caution, and 'info' makes it green. */
	private const GREEN_EXTRA_LEVELS = ['info'];
	private const INCIDENT_EXTRA_LEVELS = ['warn'];
	/** A flag station's levels shown to the overlay's readers although no flag name in the table says them. */
	public const LOCAL_EXTRA_LEVELS = ['blue'];

	/** Full-track levels that make a lap a caution lap (Y; red and black make it R and B): the flag table's lapCaution kinds. */
	private static function cautionLevels(): array {
		return Flags::levels('lapCaution');
	}

	/** The levels that make a lap green: the flag table's lapGreen kinds, and 'info'. Anything else says nothing. */
	private static function greenLevels(): array {
		return [...Flags::levels('lapGreen'), ...self::GREEN_EXTRA_LEVELS];
	}

	/** Store the start of a flag period; false if the item is unusable. Re-sent starts are ignored. */
	private function flag(array $session, array $item): bool {
		$startMs = Convert::utcMs($item['start_utc'] ?? null);
		$scope = $item['scope'] ?? null;
		$state = $item['state'] ?? null;
		$level = $item['level'] ?? null;
		if ($startMs === null || !in_array($scope, ['track', 'car', 'device', 'local'], true)
			|| !is_string($state) || !preg_match('/^[a-z0-9_]{1,32}$/', $state) || !in_array($level, self::FLAG_LEVELS, true)) {
			return false;
		}
		$code = filter_var($item['code'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => -2147483648, 'max_range' => 2147483647]]);
		$this->s->execute(
			'INSERT IGNORE INTO telemetry_flags (session_id, scope, started_at, team_id, state, label, level, code)
			 VALUES (:session, :scope, :at, :team_id, :state, :label, :level, :code)',
			['session' => $session['id'], 'scope' => $scope, 'at' => self::dt($startMs), 'state' => $state,
				'label' => Convert::str($item['label'] ?? null, 80) ?? $state, 'level' => $level, 'code' => $code === false ? null : $code],
		);
		return true;
	}

	/**
	 * A session's flag periods, oldest first: each with start_ms and end_ms
	 * (when the next period of its scope started; null while it lasts). A
	 * period repeating the state before it (a bridge restart sends the
	 * current state again) is folded into that one.
	 *
	 * @param string[] $scopes
	 * @return list<array{scope: string, state: string, label: string, level: string, start_ms: int, end_ms: ?int}>
	 */
	public function flagPeriods(string $sessionId, array $scopes = ['track', 'car', 'device']): array {
		if (!$scopes) {
			return [];
		}
		$in = [];
		$params = ['s' => $sessionId];
		foreach (array_values($scopes) as $i => $scope) {
			$in[] = ":scope{$i}";
			$params["scope{$i}"] = $scope;
		}
		$rows = $this->s->all(
			'SELECT scope, state, label, level, started_at FROM telemetry_flags
			 WHERE team_id = :team_id AND session_id = :s AND scope IN (' . implode(', ', $in) . ') ORDER BY started_at, scope',
			$params,
		);
		$out = [];
		$open = [];   // scope => index in $out of its latest period
		foreach ($rows as $r) {
			$ms = self::dtToMs((string) $r['started_at']);
			$prev = $open[$r['scope']] ?? null;
			if ($prev !== null && $out[$prev]['state'] === $r['state']) {
				continue;
			}
			if ($prev !== null) {
				$out[$prev]['end_ms'] = $ms;
			}
			$open[$r['scope']] = count($out);
			$out[] = ['scope' => $r['scope'], 'state' => $r['state'], 'label' => $r['label'], 'level' => $r['level'], 'start_ms' => $ms, 'end_ms' => null];
		}
		return $out;
	}

	/**
	 * A lap's flag from the full-track periods over it: R when a red flag
	 * was out at any time in it (session stopped), else B for a black flag
	 * to every car; otherwise G or Y when it was one throughout, GY when it
	 * started green and saw a caution, YG when it started under caution and
	 * went green.
	 * Null when no period says (no flag data, or only "no flag" states).
	 *
	 * @param list<array{scope: string, level: string, start_ms: int, end_ms: ?int}> $periods
	 */
	public static function lapFlag(array $periods, int $startMs, int $endMs): ?string {
		$seen = [];
		$stopped = null;   // the Flags::lapStop of the stopping period seen (R or B): the lap is that whatever else it saw
		foreach ($periods as $p) {
			if ($p['scope'] !== 'track' || !self::overlaps($p, $startMs, $endMs)) {
				continue;
			}
			$stop = Flags::lapStop($p['level']);
			if ($stop !== null && ($stopped === null || $stop['rank'] < $stopped['rank'])) {
				$stopped = $stop;
			}
			if (in_array($p['level'], self::cautionLevels(), true)) {
				$seen[] = 'Y';
			} elseif (in_array($p['level'], self::greenLevels(), true)) {
				$seen[] = 'G';
			}
		}
		if ($stopped !== null) {
			return $stopped['letter'];
		}
		if (!$seen) {
			return null;
		}
		// A caution that came and went within the lap still makes it GY: not a green-flag lap.
		if (count(array_unique($seen)) === 1) {
			return $seen[0];
		}
		return $seen[0] === 'G' ? 'GY' : 'YG';
	}

	/** Whether a flag period was out at any time during [$startMs, $endMs). */
	private static function overlaps(array $period, int $startMs, int $endMs): bool {
		return $period['start_ms'] < $endMs && ($period['end_ms'] === null || $period['end_ms'] > $startMs);
	}

	/** Upsert one lap item; returns the stored row, or null if the item is unusable. */
	private function lap(array $session, array $item, string $bridge, bool $fuelBridge): ?array {
		$endMs = Convert::utcMs($item['end_utc'] ?? null);
		$lapNo = filter_var($item['lap'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 1_000_000]]);
		if ($endMs === null || $lapNo === false) {
			return null;
		}
		$startMs = Convert::utcMs($item['start_utc'] ?? null);
		$seconds = $item['lap_time_s'] ?? null;
		$lapMs = is_numeric($seconds) && $seconds > 0 && $seconds < 86400 ? (int) round($seconds * 1000) : null;
		$data = [
			'lap_no' => $lapNo,
			'lap_ms' => $lapMs,
			'lap_time_source' => Convert::str($item['lap_time_source'] ?? null, 10),
			'start_at' => $startMs === null ? null : self::dt($startMs),
			'end_at' => self::dt($endMs),
			'partial' => empty($item['partial']) ? 0 : 1,
			'laps_skipped' => max(0, min(1000, (int) ($item['laps_skipped'] ?? 0))),
			'fuel_json' => is_array($item['fuel'] ?? null) ? json_encode($item['fuel'], JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION) : null,
			'stats_json' => is_array($item['stats'] ?? null) ? json_encode($item['stats'], JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION) : null,
		];
		$existing = $this->s->one(
			'SELECT * FROM telemetry_laps WHERE team_id = :team_id AND session_id = :s AND end_at = :end',
			['s' => $session['id'], 'end' => $data['end_at']],
		);
		if ($existing !== null) {
			// Two laptops following one car send the same lap: the fuel
			// laptop's copy wins, so its fuel counts stay consistent lap to lap.
			if ($existing['bridge_id'] === $bridge || $fuelBridge) {
				$this->s->update('telemetry_laps', $existing['id'], $data + ['bridge_id' => $bridge], false);
				$existing = array_merge($existing, $data, ['bridge_id' => $bridge]);
			}
			return $existing + ['is_new' => false];
		}
		$id = $this->s->insert('telemetry_laps', $data + ['session_id' => $session['id'], 'asset_id' => $session['asset_id'], 'bridge_id' => $bridge], false);
		return $this->s->find('telemetry_laps', $id) + ['is_new' => true];
	}

	// ── Pit stops (Telemetry\PitStops) ──────────────────────────────────────────

	private function pitStop(array $session, array $item, string $bridge): bool {
		return (new PitStops($this->s))->pitStop($session, $item, $bridge);
	}

	private function dashReset(array $session, array $item): bool {
		return (new PitStops($this->s))->dashReset($session, $item);
	}

	public static function stopRowIndex(array $crossings, int $atMs): ?int {
		return PitStops::stopRowIndex($crossings, $atMs);
	}

	public function applyPitStops(string $assetId): void {
		(new PitStops($this->s))->applyPitStops($assetId);
	}

	public const STOP_WAITING_NOTE = PitStops::STOP_WAITING_NOTE;

	// ── Run sheet lap log (Telemetry\Fill) ──────────────────────────────────────

	public const LOGGER_SOURCE = Fill::LOGGER_SOURCE;

	public const TYPED_LAP_TIME_WINS = Fill::TYPED_LAP_TIME_WINS;

	public const DEFAULT_REFUELS_CHANNEL = Fill::DEFAULT_REFUELS_CHANNEL;

	public const PARTIAL_SKIP_S = Fill::PARTIAL_SKIP_S;

	public const DEFAULT_TRUSTED_CHANNEL = Fill::DEFAULT_TRUSTED_CHANNEL;

	public const DEFAULT_UNDONE_CHANNEL = Fill::DEFAULT_UNDONE_CHANNEL;

	private const NOT_LOGGER_CHANNELS = Fill::NOT_LOGGER_CHANNELS;

	public const REFUEL_NOTE = Fill::REFUEL_NOTE;

	public const PRESTART_REFUEL_NOTE = Fill::PRESTART_REFUEL_NOTE;

	public const REFUEL_MISSED_NOTE = Fill::REFUEL_MISSED_NOTE;

	public static function isAutoNote(string $segment): bool {
		return Fill::isAutoNote($segment);
	}

	private function fill(array $lap, string $assetId, bool $fuelOk): bool {
		return (new Fill($this->s))->fill($lap, $assetId, $fuelOk);
	}

	public static function fuelChannels(array $car): array {
		return Fill::fuelChannels($car);
	}

	public function fillPlanId(string $assetId, string $endAt, string $source = 'telemetry', ?string $eventId = null): ?string {
		return (new Fill($this->s))->fillPlanId($assetId, $endAt, $source, $eventId);
	}

	public static function eventCovers(array $event, string $zone, string $utc): bool {
		return Fill::eventCovers($event, $zone, $utc);
	}

	public function fillStrategy(array $lap, array $plan, array $fuel): bool {
		return (new Fill($this->s))->fillStrategy($lap, $plan, $fuel);
	}

	// ── Lap rows (Telemetry\LapRows) ────────────────────────────────────────────

	public static function reconcile(Scope $s, string $planId): void {
		LapRows::reconcile($s, $planId);
	}

	public const DASH_TELEMETRY = LapRows::DASH_TELEMETRY;

	public const DASH_TYPED = LapRows::DASH_TYPED;

	public static function dashSource(array $values, ?array $existing, string $by): array {
		return LapRows::dashSource($values, $existing, $by);
	}

	public static function write(Scope $s, string $table, string $id, array $data): void {
		LapRows::write($s, $table, $id, $data);
	}

	public static function lapTimeValues(?array $row, mixed $telemetryMs): array {
		return LapRows::lapTimeValues($row, $telemetryMs);
	}

	public static function lapTime(mixed $typed, mixed $telemetry): mixed {
		return LapRows::lapTime($typed, $telemetry);
	}

	public static function litres(mixed $value, ?string $unit): ?float {
		return LapRows::litres($value, $unit);
	}

	public static function keepFilled(array $row, array $existing, ?string $userId = null, ?int $pitSeen = null, ?string $flagSeen = null, ?float $dashSeen = null): array {
		return LapRows::keepFilled($row, $existing, $userId, $pitSeen, $flagSeen, $dashSeen);
	}

	public static function absorbTwin(Scope $s, string $planId, array $row, array &$absorbed): array {
		return LapRows::absorbTwin($s, $planId, $row, $absorbed);
	}

	// ── Logger data, live ─────────────────────────────────────────────────────

	/**
	 * Columns the Logger data page offers for a sheet fed by telemetry: each
	 * channel in the car's latest session, as its per-lap average plus
	 * "<channel> min" and "<channel> max".
	 *
	 * @return string[]
	 */
	public static function liveColumns(Scope $s, array $plan): array {
		$json = $plan['entry_id'] ? $s->value(
			'SELECT ts.channels_json FROM telemetry_sessions ts JOIN event_entries en ON en.asset_id = ts.asset_id AND en.team_id = ts.team_id
			 WHERE ts.team_id = :team_id AND en.id = :entry AND ts.channels_json IS NOT NULL ORDER BY ts.last_seen_at DESC LIMIT 1',
			['entry' => $plan['entry_id']],
		) : null;
		$columns = [];
		foreach (array_column(json_decode((string) $json, true) ?: [], 'name') as $name) {
			if (is_string($name) && !in_array($name, self::NOT_LOGGER_CHANNELS, true)) {
				array_push($columns, $name, $name . ' min', $name . ' max');
			}
		}
		return $columns;
	}

	/**
	 * Per-lap values of the chosen columns for the laps this sheet's rows
	 * were filled from, read from the telemetry laps (nothing is stored for
	 * it). Only laps that ended after $afterMs, so an open sheet gets new
	 * laps without the whole table each time. Keyed by telemetry lap id,
	 * which the sheet's rows carry; a value the lap doesn't have is null.
	 *
	 * @param string[] $columns
	 * @return array{laps: array<string, array<string, ?float>>, cursor: int}
	 */
	public function liveLogger(array $plan, array $columns, int $afterMs): array {
		$select = [];
		$params = ['plan' => $plan['id'], 'after' => self::dt(max(0, $afterMs))];
		$keys = [];
		foreach (array_values($columns) as $i => $col) {
			$stat = 'avg';
			$channel = $col;
			if (preg_match('/^(.+) (min|max)$/', $col, $m)) {
				[$channel, $stat] = [$m[1], $m[2]];
			}
			if (!preg_match('/^[A-Za-z0-9_.\-]{1,60}$/', $channel)) {
				continue;
			}
			$select[] = "JSON_EXTRACT(tl.stats_json, :p{$i}) AS c{$i}";
			$params["p{$i}"] = '$."' . $channel . '".' . $stat;
			$keys["c{$i}"] = $col;
		}
		$rows = $this->s->all(
			'SELECT tl.id, tl.end_at' . ($select ? ', ' . implode(', ', $select) : '') . '
			 FROM strategy_laps sl JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id AND tl.team_id = sl.team_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND tl.end_at > :after
			 ORDER BY tl.end_at',
			$params,
		);
		$laps = [];
		$cursor = $afterMs;
		foreach ($rows as $r) {
			$values = [];
			foreach ($keys as $alias => $col) {
				$values[$col] = is_numeric($r[$alias]) ? (float) $r[$alias] : null;
			}
			$laps[$r['id']] = $values;
			$cursor = max($cursor, self::dtToMs((string) $r['end_at']));
		}
		return ['laps' => $laps, 'cursor' => $cursor];
	}

	/**
	 * What the run sheet shows about its car: is telemetry arriving, the last
	 * lap, and anything holding the fill back. hidden = the car has no
	 * Podium device and fill is off, so there's nothing to show.
	 */
	public function statusForPlan(array $plan, ?int $nowMs = null): array {
		$status = [
			'hidden' => false,
			'fill' => (bool) $plan['telemetry_fill'],
			'car' => null,
			'linked' => false,
			'last_seen_at' => null,
			'last_lap' => null,
			'logger_import' => null,
			'fuel_untrusted' => false,
			'live_fuel' => null,
			'second_bridge' => false,
			'alarm' => null,
			'pre_start' => null,
			'held' => 0,
			'no_official_lap' => null,
			'fuel_commands' => [],
			'flags' => null,
			'incidents' => [],
		];
		$car = $plan['entry_id'] ? $this->s->one(
			'SELECT a.id, a.nickname, a.podium_device, a.podium_fuel_used_channel, a.podium_fuel_used_unit, a.podium_fuel_refuels_channel, a.podium_fuel_trusted_channel, en.race_number FROM event_entries en JOIN assets a ON a.id = en.asset_id
			 WHERE en.id = :entry AND en.team_id = :team_id',
			['entry' => $plan['entry_id']],
		) : null;
		$status['linked'] = $car !== null && $car['podium_device'] !== null && $car['podium_device'] !== '';
		if (!$status['linked'] && !$status['fill']) {
			return ['hidden' => true] + $status;
		}
		$source = $this->s->value('SELECT source_name FROM strategy_logger WHERE team_id = :team_id AND plan_id = :plan', ['plan' => $plan['id']]);
		$status['logger_import'] = $source;
		if ($car === null) {
			return $status;
		}
		$status['car'] = $car['nickname'];
		$status['alarm'] = (new Bridge($this->s))->alarmFor($car['id']);
		$status['fuel_commands'] = FuelCommands::recent($this->s, $car['id']);
		// A sheet with a start time shows only laps, fuel and flags from its own
		// time (Timing::shownWindowMs()): the car's telemetry session can span
		// a weekend of sheets. last_seen_at stays the car's latest, so the
		// crew can see the bridge is up before the session.
		$nowMs ??= (int) floor(microtime(true) * 1000);
		$window = Timing::shownWindowMs($this->s, $plan);
		$windowSql = $window === null ? '' : ' AND end_at >= :from' . ($window[1] === null ? '' : ' AND end_at < :to');
		$windowParams = $window === null ? [] : ['from' => self::dt($window[0])] + ($window[1] === null ? [] : ['to' => self::dt($window[1])]);
		$past = $window !== null && $window[1] !== null && $nowMs >= $window[1];
		// Once the car's next sheet has taken over: the telemetry session of the car's last lap in this sheet's time, not a later one.
		$lapSession = $past ? $this->s->value(
			'SELECT session_id FROM telemetry_laps WHERE team_id = :team_id AND asset_id = :asset' . $windowSql . ' ORDER BY end_at DESC LIMIT 1',
			['asset' => $car['id']] + $windowParams,
		) : null;
		$session = ($lapSession !== null ? $this->s->one(
			'SELECT id, last_seen_at, other_bridge_at FROM telemetry_sessions WHERE team_id = :team_id AND id = :id',
			['id' => $lapSession],
		) : null) ?? $this->s->one(
			'SELECT id, last_seen_at, other_bridge_at FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :asset
			 ORDER BY last_seen_at DESC LIMIT 1',
			['asset' => $car['id']],
		);
		if ($session !== null) {
			$status['last_seen_at'] = $session['last_seen_at'];
			$status['second_bridge'] = $session['other_bridge_at'] !== null;
			$last = $this->s->one(
				'SELECT lap_no, lap_ms, start_at, end_at, session_id, partial, stats_json FROM telemetry_laps WHERE team_id = :team_id AND session_id = :s'
				. $windowSql . ' ORDER BY end_at DESC LIMIT 1',
				['s' => $session['id']] + $windowParams,
			);
			$lapStats = $last === null ? [] : (json_decode((string) $last['stats_json'], true) ?: []);
			if ($last !== null) {
				// Dash used is waiting for a trusted count (after an outage or restart: the next refuel).
				if ($car['podium_fuel_used_channel']) {
					$trust = $lapStats[self::fuelChannels($car)['trusted']]['last'] ?? null;
					$status['fuel_untrusted'] = !is_numeric($trust) || (float) $trust !== 1.0;
				}
				unset($last['stats_json']);
				// Why the last lap is a pace row: it is from before the start.
				$green = $status['fill'] && (int) $last['partial'] === 0 ? (new StartGate($this->s))->preStart($plan, $last) : null;
				$status['pre_start'] = $green === null ? null : ['lap' => (int) $last['lap_no'], 'start_ms' => $green];
				unset($last['start_at'], $last['session_id'], $last['partial']);
			}
			$status['last_lap'] = $last;
			$status['live_fuel'] = $window !== null && ($nowMs < $window[0] || $past) ? null : $this->liveFuel($session['id'], $car, $lapStats, $nowMs);
			[$status['flags'], $status['incidents']] = $this->flagStatus($session['id'], $plan['id'], $window);
			if ($status['fill'] && $plan['race_start_at']) {
				$gate = new StartGate($this->s);
				$status['no_official_lap'] = $gate->noOfficialLap($plan) ? (string) ($car['race_number'] ?? '') : null;
				$status['held'] = count(array_filter($this->pendingLaps($plan, $car['id']), fn ($l) => $gate->held($plan, $l)));
			}
		}
		return $status;
	}

	/** A live fuel sample older than this (ms) is not shown: the car's fuel now is unknown. */
	public const LIVE_FUEL_MAX_AGE_MS = 60000;

	/**
	 * The session's newest sample's fuel channels, for the readout between lap
	 * crossings: {utc, used_l, refuels, trusted, lap_refuels}. lap_refuels is
	 * the refuel count at the end of the newest lap, so a higher count in the
	 * sample is a refuel the lap rows haven't reached. Null when the car has
	 * no fuel channel, the sample is older than LIVE_FUEL_MAX_AGE_MS, or it
	 * lacks any of the three channels.
	 *
	 * @param array<string, mixed> $lapStats the newest lap's channel stats
	 */
	private function liveFuel(string $sessionId, array $car, array $lapStats, int $nowMs): ?array {
		$ch = self::fuelChannels($car);
		if ($ch['used'] === null) {
			return null;
		}
		$row = $this->s->one(
			'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s ORDER BY at DESC LIMIT 1',
			['s' => $sessionId],
		);
		if ($row === null || $nowMs - self::dtToMs((string) $row['at']) > self::LIVE_FUEL_MAX_AGE_MS) {
			return null;
		}
		$data = json_decode((string) $row['data_json'], true) ?: [];
		$used = self::litres($data[$ch['used']] ?? null, $ch['unit']);
		if ($used === null || !is_numeric($data[$ch['refuels']] ?? null) || !is_numeric($data[$ch['trusted']] ?? null)) {
			return null;
		}
		$lapRefuels = $lapStats[$ch['refuels']]['last'] ?? null;
		return [
			'utc' => (string) $row['at'],
			'used_l' => $used,
			'refuels' => (int) $data[$ch['refuels']],
			'trusted' => (int) $data[$ch['trusted']],
			'lap_refuels' => is_numeric($lapRefuels) ? (int) $lapRefuels : null,
		];
	}

	/** Levels that count as an incident in the sheet's flag log. */
	private static function incidentLevels(): array {
		return [...Flags::levels('lapCaution'), ...self::INCIDENT_EXTRA_LEVELS];
	}

	/**
	 * What the run sheet shows of race control's flags: the current period of
	 * each scope (null with no flag data at all), and the incidents, newest
	 * first, each with the sheet's laps it covered (first and last seq).
	 * With $window (Timing::shownWindowMs()), only what belongs to the
	 * sheet's time: the car's telemetry session can span a whole weekend of
	 * races. Incidents are the periods that started in it. The current flag
	 * may also be one still out from shortly before it (started within
	 * Timing::SESSION_MARGIN_MS of its start), never an older one: the last
	 * race's final red, with nothing after it, is no flag for this sheet
	 * until race control's next change.
	 *
	 * @param ?array{0: int, 1: ?int} $window
	 * @return array{0: ?array, 1: list<array>}
	 */
	private function flagStatus(string $sessionId, string $planId, ?array $window): array {
		$periods = $this->flagPeriods($sessionId, ['track', 'car', 'device', 'local']);
		if ($window !== null) {
			$carryFrom = $window[0] - Timing::SESSION_MARGIN_MS;
			$periods = array_values(array_filter($periods, fn ($p) => $p['start_ms'] >= $carryFrom && self::overlaps($p, $window[0], $window[1] ?? PHP_INT_MAX)));
		}
		if (!$periods) {
			return [null, []];
		}
		$current = ['track' => null, 'car' => null, 'device' => null, 'local' => null];
		foreach ($periods as $p) {
			$current[$p['scope']] = $p;
		}
		$laps = $this->s->all(
			'SELECT sl.seq, tl.start_at, tl.end_at FROM strategy_laps sl JOIN telemetry_laps tl ON tl.id = sl.telemetry_lap_id
			 WHERE sl.team_id = :team_id AND sl.plan_id = :plan AND sl.deleted_at IS NULL AND tl.session_id = :s AND tl.start_at IS NOT NULL ORDER BY sl.seq',
			['plan' => $planId, 's' => $sessionId],
		);
		foreach ($laps as &$l) {
			$l = [(int) $l['seq'], self::dtToMs((string) $l['start_at']), self::dtToMs((string) $l['end_at'])];
		}
		unset($l);
		$incidents = [];
		foreach (array_reverse($periods) as $p) {
			if (!in_array($p['level'], self::incidentLevels(), true) || ($window !== null && $p['start_ms'] < $window[0])) {
				continue;
			}
			$from = $to = null;
			foreach ($laps as [$seq, $ls, $le]) {
				if (self::overlaps($p, $ls, $le)) {
					$from ??= $seq;
					$to = $seq;
				}
			}
			$incidents[] = $p + ['laps' => $from === null ? null : [$from, $to]];
			if (count($incidents) >= 200) {
				break;
			}
		}
		return [$current, $incidents];
	}

	/** Channel names from the car's latest telemetry session, for the car form's suggestions. */
	public static function channelNames(?string $assetId): array {
		if ($assetId === null) {
			return [];
		}
		$json = scope()->value(
			'SELECT channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :asset AND channels_json IS NOT NULL
			 ORDER BY last_seen_at DESC LIMIT 1',
			['asset' => $assetId],
		);
		$names = array_column(json_decode((string) $json, true) ?: [], 'name');
		return array_values(array_filter($names, 'is_string'));
	}

	// ── Conversions (Telemetry\Convert) ───────────────────────────────────────

	public static function dt(int $ms): string {
		return Convert::dt($ms);
	}

	public static function nowDt(): string {
		return Convert::nowDt();
	}

	public static function dtToMs(string $dt): int {
		return Convert::dtToMs($dt);
	}
}
