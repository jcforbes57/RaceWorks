<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Crypto;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry\Convert;
use RaceWorks\Telemetry\Fill;

/**
 * The podium-tap bridge's control panel (docs/telemetry.md, "The bridge").
 *
 * The bridge asks what to follow (follow()), reports how it is (report()),
 * and sends official laps from Race Monitor (timing()). Everything goes
 * through a Scope for the team its key names.
 */
final class Bridge {
	public const POLL_S = 60;
	/** A report older than this is a bridge that has gone quiet: its alarms say nothing about now. */
	public const REPORT_FRESH_S = 600;
	/** An install that has not reported for this long is silent: stopped, or cannot reach RaceWorks. */
	public const SILENT_S = 120;
	/** Podium's sign-in cookie lasts this long from when the bridge saved it. */
	public const COOKIE_DAYS = 7;
	public const MAX_ITEMS = 2000;
	/** A new flag ends the period before it, whose tail was only a guess: laps from this far before it are judged again. */
	private const REJUDGE_BEFORE_MS = 900_000;

	public function __construct(private Scope $s) {
	}

	// ── Which install works ─────────────────────────────────────────────────

	/**
	 * Which install does the team's work. `bridge_id` is the picked install while it is reporting, else null:
	 * Automatic, where every install works. `picked` is the team's choice, `silent_s` how long it has been
	 * quiet when `picked` is set but not `bridge_id` (null if it never reported).
	 *
	 * @return array{bridge_id: ?string, picked: ?string, silent_s: ?int}
	 */
	public static function active(Scope $s): array {
		$picked = $s->value('SELECT preferred_bridge_id FROM teams WHERE id = :team_id');
		$picked = is_string($picked) && $picked !== '' ? $picked : null;
		if ($picked === null) {
			return ['bridge_id' => null, 'picked' => null, 'silent_s' => null];
		}
		$ago = $s->value('SELECT TIMESTAMPDIFF(SECOND, reported_at, UTC_TIMESTAMP()) FROM bridge_reports WHERE team_id = :team_id AND bridge_id = :b', ['b' => $picked]);
		$silent = $ago === null ? null : max(0, (int) $ago);
		if ($silent !== null && $silent <= self::SILENT_S) {
			return ['bridge_id' => $picked, 'picked' => $picked, 'silent_s' => null];
		}
		return ['bridge_id' => null, 'picked' => $picked, 'silent_s' => $silent];
	}

	/** Set the team's pick (null: Automatic). */
	public function pick(?string $bridgeId): void {
		$this->s->execute('UPDATE teams SET preferred_bridge_id = :b WHERE id = :team_id', ['b' => $bridgeId === null || $bridgeId === '' ? null : mb_substr($bridgeId, 0, 64)]);
	}

	// ── What to follow ──────────────────────────────────────────────────────

	/**
	 * GET /api/bridge: the team's cars with a Podium device, events around today, and a pasted cookie waiting to be collected.
	 * `$bridgeId` is the asking install, which is offered fuel commands for the cars it sends fuel counters for,
	 * and Sentinel commands for the cars whose Sentinel it reports.
	 */
	public function follow(?int $nowMs = null, ?string $bridgeId = null): array {
		$nowUtc = Convert::dt($nowMs ?? (int) floor(microtime(true) * 1000));
		$team = $this->s->one('SELECT id, name FROM teams WHERE id = :team_id');
		$active = self::active($this->s)['bridge_id'];
		if ($active !== null && $bridgeId !== $active) {
			// Another install was picked: this one stands by, with nothing to follow and no cookie to take.
			return ['v' => 1, 'server_utc' => (int) floor(microtime(true) * 1000), 'team' => $team, 'poll_s' => self::POLL_S,
				'standby' => true, 'active_bridge' => $active, 'cars' => [], 'events' => [], 'podium_cookie' => null];
		}
		$cars = $this->s->all(
			"SELECT id AS asset_id, nickname AS name, COALESCE(default_number, '') AS number, podium_device
			 FROM assets WHERE team_id = :team_id AND podium_device IS NOT NULL AND podium_device <> '' ORDER BY nickname, id",
		);
		$commands = FuelCommands::pendingByCar($this->s, $bridgeId);
		$sentinel = Sentinel::pendingByCar($this->s, $bridgeId);
		foreach ($cars as &$car) {
			$car['commands'] = array_merge($commands[$car['asset_id']] ?? [], $sentinel[$car['asset_id']] ?? []);
		}
		unset($car);
		$events = [];
		$rows = $this->s->all(
			'SELECT e.id, e.name, e.start_date, e.end_date, e.race_monitor_race, e.redmist_event, e.track_id, t.name AS track_name, t.short_name AS track_short, COALESCE(t.timezone, tm.timezone) AS zone
			 FROM events e LEFT JOIN tracks t ON t.id = e.track_id AND (t.team_id = e.team_id OR t.is_shared = 1) JOIN teams tm ON tm.id = e.team_id
			 WHERE e.team_id = :team_id AND e.start_date <= DATE_ADD(UTC_DATE(), INTERVAL 3 DAY) AND e.end_date >= DATE_SUB(UTC_DATE(), INTERVAL 3 DAY)
			 ORDER BY e.start_date, e.id',
		);
		foreach ($rows as $e) {
			if (!Fill::eventCovers($e, (string) $e['zone'], $nowUtc)) {
				continue;
			}
			$events[] = [
				'id' => $e['id'], 'name' => $e['name'], 'starts_on' => $e['start_date'], 'ends_on' => $e['end_date'],
				'timezone' => $e['zone'], 'race_monitor_race' => $e['race_monitor_race'] ?: null,
				// The event's Red Mist event id (docs/redmist.md): the primary live timing when set.
				'redmist_event' => $e['redmist_event'] === null ? null : (int) $e['redmist_event'],
				// The event's track, for GET /api/tracks/{slug}.json (sectors and corners).
				'track' => $e['track_id'] ? ['id' => $e['track_id'], 'slug' => TrackSectors::slugOf(['name' => $e['track_name'], 'short_name' => $e['track_short']]), 'name' => $e['track_name']] : null,
				'entries' => $this->s->all(
					"SELECT en.asset_id, COALESCE(NULLIF(en.race_number, ''), a.default_number, '') AS number
					 FROM event_entries en JOIN assets a ON a.id = en.asset_id AND a.team_id = en.team_id
					 WHERE en.team_id = :team_id AND en.event_id = :event ORDER BY a.nickname, en.id",
					['event' => $e['id']],
				),
			];
		}
		return [
			'v' => 1,
			'server_utc' => (int) floor(microtime(true) * 1000),
			'team' => $team,
			'poll_s' => self::POLL_S,
			'cars' => $cars,
			'events' => $events,
			'podium_cookie' => $this->pendingCookie(),
		];
	}

	// ── The Podium sign-in ──────────────────────────────────────────────────

	/** Keep a pasted podium_refresh_token for the bridge to collect, replacing any earlier one. */
	public function setCookie(string $value): void {
		$this->s->transaction(function () use ($value) {
			$this->s->execute('DELETE FROM bridge_cookies WHERE team_id = :team_id');
			$this->s->insert('bridge_cookies', ['value_enc' => Crypto::encrypt($value), 'pasted_at' => gmdate('Y-m-d H:i:s')], false);
		});
	}

	public function pendingCookie(): ?array {
		$row = $this->s->one('SELECT id, value_enc, pasted_at FROM bridge_cookies WHERE team_id = :team_id');
		$value = $row === null ? null : Crypto::decrypt($row['value_enc']);
		return $value === null ? null : ['id' => $row['id'], 'value' => $value, 'pasted_at' => gmdate('Y-m-d\TH:i:s\Z', strtotime($row['pasted_at'] . ' UTC'))];
	}

	/** When the pending cookie was pasted (for the settings page), without its value. */
	public function pendingCookiePastedAt(): ?string {
		return $this->s->value('SELECT pasted_at FROM bridge_cookies WHERE team_id = :team_id');
	}

	// ── Health ──────────────────────────────────────────────────────────────

	/**
	 * POST /api/bridge/status: keep the latest report of this bridge install,
	 * and drop the pending cookie when the report says it collected it.
	 * @throws \InvalidArgumentException when the report names no bridge
	 */
	public function report(array $body, ?string $remoteAddr = null, ?string $keyId = null): void {
		$bridgeId = $body['bridge_id'] ?? null;
		if (!is_string($bridgeId) || !preg_match('/^[A-Za-z0-9-]{1,64}$/', $bridgeId)) {
			throw new \InvalidArgumentException('A status report needs a bridge_id.');
		}
		$saved = $body['podium']['cookie_saved_utc'] ?? null;
		$this->s->execute(
			'INSERT INTO bridge_reports (id, team_id, bridge_id, version, podium_state, cookie_saved_at, report_json, remote_addr, telemetry_key_id, reported_at, created_at, updated_at)
			 VALUES (:id, :team_id, :bridge, :version, :state, :saved, :json, :addr, :key, UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP())
			 ON DUPLICATE KEY UPDATE version = VALUES(version), podium_state = VALUES(podium_state), cookie_saved_at = VALUES(cookie_saved_at),
				report_json = VALUES(report_json), remote_addr = VALUES(remote_addr), telemetry_key_id = VALUES(telemetry_key_id), reported_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()',
			[
				'id' => \RaceWorks\Core\Uuid::v7(), 'bridge' => $bridgeId,
				'version' => is_string($body['version'] ?? null) ? mb_substr($body['version'], 0, 40) : null,
				'state' => is_string($body['podium']['state'] ?? null) ? mb_substr($body['podium']['state'], 0, 20) : null,
				'saved' => is_numeric($saved) && $saved >= 946684800000 && $saved <= (time() + 86400) * 1000 ? gmdate('Y-m-d H:i:s', intdiv((int) $saved, 1000)) : null,
				'json' => json_encode($body, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE),
				'addr' => $remoteAddr === null || $remoteAddr === '' ? null : mb_substr($remoteAddr, 0, 45), 'key' => $keyId,
			],
		);
		FuelCommands::ack($this->s, $body['commands'] ?? null, $bridgeId);
		Sentinel::store($this->s, $body['sentinel'] ?? null, $bridgeId);
		Sentinel::ack($this->s, $body['commands'] ?? null, $bridgeId);
		$taken = $body['cookie_taken'] ?? null;
		if (is_string($taken) && $taken !== '') {
			$this->s->execute('DELETE FROM bridge_cookies WHERE team_id = :team_id AND id = :id', ['id' => $taken]);
		}
	}

	/**
	 * The command acks in a status report ([{id, status: applied|failed, message,
	 * applied_utc}]), checked: at most 100, each with a uuid id and a known status;
	 * the message passed through $clean (if given) and then cut to $messageMax
	 * (null when blank); `at` from applied_utc when it is a sane time, else now.
	 * Each kind of command picks out its own ids.
	 * @return list<array{id: string, status: string, message: ?string, at: string}>
	 */
	public static function acks(mixed $acks, int $messageMax, ?\Closure $clean = null): array {
		$out = [];
		foreach (is_array($acks) ? array_slice($acks, 0, 100) : [] as $a) {
			$id = is_array($a) ? ($a['id'] ?? null) : null;
			$status = is_array($a) ? ($a['status'] ?? null) : null;
			if (!is_string($id) || !\RaceWorks\Core\Uuid::valid($id) || !in_array($status, ['applied', 'failed'], true)) {
				continue;
			}
			$at = is_numeric($a['applied_utc'] ?? null) && $a['applied_utc'] > 946684800000 && $a['applied_utc'] < (time() + 86400) * 1000 ? (int) $a['applied_utc'] : (int) floor(microtime(true) * 1000);
			$msg = mb_substr(trim(is_scalar($a['message'] ?? null) ? (string) $a['message'] : ''), 0, 4 * $messageMax);
			$msg = trim(mb_substr($clean === null ? $msg : $clean($msg), 0, $messageMax));
			$out[] = ['id' => $id, 'status' => $status, 'message' => $msg === '' ? null : $msg, 'at' => Convert::dt($at)];
		}
		return $out;
	}

	/**
	 * Store each ack with $store. One the database refuses is stored again with
	 * a placeholder message, and if that fails too it is logged and skipped:
	 * a bad ack never fails the report (the bridge resends unacked ones with
	 * every report, so a failure here would repeat until it restarts).
	 * @param list<array{id: string, status: string, message: ?string, at: string}> $acks
	 */
	public static function storeAcks(array $acks, \Closure $store): void {
		foreach ($acks as $a) {
			try {
				$store($a);
			} catch (\PDOException $e) {
				try {
					$store(['message' => 'The bridge\'s message could not be stored.'] + $a);
				} catch (\PDOException $e2) {
					error_log(gmdate('Y-m-d\TH:i:s\Z') . ' bridge ack ' . $a['id'] . ' not stored: ' . $e2->getMessage());
				}
			}
		}
	}

	/** Each bridge's latest report, newest first, for Settings → Telemetry. */
	public function reports(): array {
		$out = [];
		foreach ($this->s->all('SELECT r.*, k.name AS key_name FROM bridge_reports r LEFT JOIN telemetry_keys k ON k.id = r.telemetry_key_id AND k.team_id = r.team_id WHERE r.team_id = :team_id ORDER BY r.reported_at DESC') as $r) {
			$r['report'] = json_decode((string) $r['report_json'], true) ?: [];
			$r['cookie_expires_at'] = $r['cookie_saved_at'] === null ? null : gmdate('Y-m-d H:i:s', strtotime($r['cookie_saved_at'] . ' UTC') + self::COOKIE_DAYS * 86400);
			unset($r['report_json']);
			$out[] = $r;
		}
		return $out;
	}

	/** What a recent bridge report says is wrong with this car (its alarm), if anything. */
	public function alarmFor(string $assetId): ?string {
		$rows = $this->s->column(
			'SELECT report_json FROM bridge_reports WHERE team_id = :team_id AND reported_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . self::REPORT_FRESH_S . ' SECOND) ORDER BY reported_at DESC',
		);
		foreach ($rows as $json) {
			foreach ((json_decode((string) $json, true)['cars'] ?? []) as $car) {
				if (($car['asset_id'] ?? null) === $assetId && is_string($car['alarm'] ?? null) && trim($car['alarm']) !== '') {
					return mb_substr(trim($car['alarm']), 0, 200);
				}
			}
		}
		return null;
	}

	// ── Official timing ─────────────────────────────────────────────────────

	/**
	 * POST /api/timing: official laps, class bests and flags from Race Monitor
	 * or Red Mist. An item names its event by `race` (the event's Race Monitor
	 * race) or, when that is empty or matches no event, by `redmist_event`
	 * (its Red Mist event id). Laps are kept for the car whether or not a run
	 * sheet is filling, and fill the sheet of the car that is. An item for an
	 * event, car or kind we don't know is ignored. Malformed batches throw
	 * \InvalidArgumentException.
	 *
	 * @return array{laps: int, filled: int, ignored: int, flags: int}
	 */
	public function timing(array $batch): array {
		$items = $batch['items'] ?? null;
		if (!is_array($items) || !array_is_list($items) || count($items) > self::MAX_ITEMS) {
			throw new \InvalidArgumentException('A batch needs a list of items (at most ' . self::MAX_ITEMS . ').');
		}
		$out = ['laps' => 0, 'filled' => 0, 'ignored' => 0, 'flags' => 0];
		$newFlags = [];   // race => earliest start of a flag stored now
		$now = (int) floor(microtime(true) * 1000);
		$fill = new Fill($this->s);
		$timing = new Timing($this->s);
		$buckets = [];
		foreach ($items as $item) {
			$kind = is_array($item) ? ($item['kind'] ?? null) : null;
			$session = is_array($item) ? mb_substr(trim((string) ($item['session_key'] ?? '')), 0, 80) : '';
			[$events, $raceKey] = is_array($item) ? $this->eventsForItem($item) : [[], null];
			if (!$events || $session === '') {
				$out['ignored']++;
				continue;
			}
			$name = mb_substr(trim((string) ($item['session_name'] ?? '')), 0, 120) ?: null;
			if ($kind === 'official_lap') {
				$lap = Timing::cleanLap(['crossed_ms' => $item['crossed_utc'] ?? null] + $item, $now);
				$entry = $lap === null ? null : $this->entryFor($events, trim((string) ($item['car'] ?? '')), Convert::dt($lap['crossed_ms']));
				if ($entry === null) {
					$out['ignored']++;
					continue;
				}
				$plan = $fill->fillPlanId($entry['asset_id'], Convert::dt($lap['crossed_ms']), 'timing', $entry['event_id']);
				$buckets[$entry['asset_id'] . '|' . $session . '|' . $plan] ??= $entry + ['session' => $session, 'name' => $name, 'plan' => $plan, 'laps' => []];
				$buckets[$entry['asset_id'] . '|' . $session . '|' . $plan]['laps'][] = $lap;
			} elseif ($kind === 'class_best') {
				$timing->classBest($session, $name, ['class' => $item['class'] ?? null, 'ms' => $item['ms'] ?? null, 'car' => $item['car'] ?? null, 'name' => $item['name'] ?? null]);
				// for_car: our car this class is for; its sheet learns the class, as when its browser sends it.
				$nowUtc = Convert::dt($now);
				$ours = is_scalar($item['for_car'] ?? null) ? $this->entryFor($events, trim((string) $item['for_car']), $nowUtc) : null;
				$sheet = $ours === null ? null : $fill->fillPlanId($ours['asset_id'], $nowUtc, 'timing', $ours['event_id']);
				if ($sheet !== null && Timing::className($item['class'] ?? null) !== '') {
					Timing::noteSession($this->s, $this->s->find('strategy_plans', $sheet), $session, (string) $item['class']);
				}
			} elseif ($kind === 'standing') {
				$ours = is_scalar($item['car'] ?? null) ? $this->entryFor($events, trim((string) $item['car']), Convert::dt($now)) : null;
				if ($ours === null || !$this->standing($ours['asset_id'], $session, $name, ['race' => $raceKey] + $item, $now)) {
					$out['ignored']++;
				}
			} elseif ($kind === 'official_flag' && is_numeric($item['start_utc'] ?? null) && $item['start_utc'] >= $now - 7 * 86_400_000 && $item['start_utc'] <= $now + 120_000 && trim((string) ($item['flag'] ?? '')) !== '') {
				$added = $this->s->execute(
					'INSERT IGNORE INTO timing_flags (id, team_id, race, session_key, flag, started_at, created_at, updated_at)
					 VALUES (:id, :team_id, :race, :session, :flag, :at, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
					['id' => \RaceWorks\Core\Uuid::v7(), 'race' => $raceKey, 'session' => $session,
						'flag' => mb_substr(trim((string) $item['flag']), 0, 20), 'at' => Convert::dt((int) $item['start_utc'])],
				);
				if ($added > 0) {
					$race = $raceKey;
					$newFlags[$race] = min($newFlags[$race] ?? PHP_INT_MAX, (int) $item['start_utc']);
				}
				$out['flags'] += $added;
			} else {
				$out['ignored']++;
			}
		}
		foreach ($buckets as $b) {
			$plan = $b['plan'] === null ? null : $this->s->find('strategy_plans', $b['plan']);
			// record() takes at most MAX_LAPS a call.
			$session = $b['session'];
			foreach (array_chunk($b['laps'], Timing::MAX_LAPS) as $laps) {
				$r = $timing->record($plan, $b['asset_id'], $b['number'], $b['session'], $b['name'], $laps);
				$out['laps'] += $r['recorded'];
				$out['filled'] += $r['filled'];
				$session = $r['session'];
			}
			// The sheet these laps filled (or would) learns which timing session it saw, judged at the lap's crossing.
			if ($plan !== null) {
				Timing::noteSession($this->s, $this->s->find('strategy_plans', $plan['id']), $session, null, intdiv(max(array_column($b['laps'], 'crossed_ms')), 1000));
			}
		}
		// A new official flag can change laps already filled from the FT200's flags.
		$lapFlags = new LapFlags($this->s);
		foreach ($newFlags as $race => $since) {
			foreach ($this->s->column(
				'SELECT sp.id FROM strategy_plans sp JOIN events e ON e.id = sp.event_id AND e.team_id = sp.team_id
				 WHERE sp.team_id = :team_id AND (e.race_monitor_race = :race OR (COALESCE(e.race_monitor_race, \'\') = \'\' AND CONCAT(\'redmist:\', e.redmist_event) = :race2))',
				['race' => $race, 'race2' => $race],
			) as $planId) {
				$lapFlags->rejudge($planId, $since - self::REJUDGE_BEFORE_MS);
			}
		}
		return $out;
	}

	/**
	 * Keep where our car runs (a standing item), the latest per car and timing
	 * session: one with an older at_utc than the kept one is dropped.
	 */
	private function standing(string $assetId, string $session, ?string $name, array $item, int $now): bool {
		$at = $item['at_utc'] ?? null;
		if (!is_numeric($at) || $at < $now - 86_400_000 || $at > $now + 120_000) {
			return false;
		}
		$int = fn ($v, int $max = 100000) => is_numeric($v) && $v >= 0 && $v <= $max ? (int) $v : null;
		$side = function ($v) use ($int): array {
			$car = is_array($v) && is_scalar($v['car'] ?? null) ? mb_substr(trim((string) $v['car']), 0, 10) : '';
			return $car === '' ? [null, null] : [$car, $int($v['ms'] ?? null, 86_400_000)];
		};
		[$aheadCar, $aheadMs] = $side($item['ahead'] ?? null);
		[$behindCar, $behindMs] = $side($item['behind'] ?? null);
		$this->s->execute(
			'INSERT INTO timing_standings (id, team_id, asset_id, race, session_key, session_name, car_number, class_name, position_overall, cars_overall,
				position_class, cars_class, laps, ahead_car, ahead_ms, behind_car, behind_ms, time_left_s, laps_to_go, at_ms, created_at, updated_at)
			 VALUES (:id, :team_id, :asset, :race, :session, :sname, :car, :class, :pos, :of, :cpos, :cof, :laps, :ac, :am, :bc, :bm, :left, :togo, :at, UTC_TIMESTAMP(), UTC_TIMESTAMP())
			 ON DUPLICATE KEY UPDATE
				session_name = IF(VALUES(at_ms) >= at_ms, VALUES(session_name), session_name), car_number = IF(VALUES(at_ms) >= at_ms, VALUES(car_number), car_number),
				class_name = IF(VALUES(at_ms) >= at_ms, VALUES(class_name), class_name),
				position_overall = IF(VALUES(at_ms) >= at_ms, VALUES(position_overall), position_overall), cars_overall = IF(VALUES(at_ms) >= at_ms, VALUES(cars_overall), cars_overall),
				position_class = IF(VALUES(at_ms) >= at_ms, VALUES(position_class), position_class), cars_class = IF(VALUES(at_ms) >= at_ms, VALUES(cars_class), cars_class),
				laps = IF(VALUES(at_ms) >= at_ms, VALUES(laps), laps),
				ahead_car = IF(VALUES(at_ms) >= at_ms, VALUES(ahead_car), ahead_car), ahead_ms = IF(VALUES(at_ms) >= at_ms, VALUES(ahead_ms), ahead_ms),
				behind_car = IF(VALUES(at_ms) >= at_ms, VALUES(behind_car), behind_car), behind_ms = IF(VALUES(at_ms) >= at_ms, VALUES(behind_ms), behind_ms),
				time_left_s = IF(VALUES(at_ms) >= at_ms, VALUES(time_left_s), time_left_s), laps_to_go = IF(VALUES(at_ms) >= at_ms, VALUES(laps_to_go), laps_to_go),
				at_ms = GREATEST(at_ms, VALUES(at_ms)), updated_at = UTC_TIMESTAMP()',
			[
				'id' => \RaceWorks\Core\Uuid::v7(), 'asset' => $assetId, 'race' => mb_substr((string) $item['race'], 0, 20), 'session' => $session, 'sname' => $name,
				'car' => mb_substr(trim((string) $item['car']), 0, 10), 'class' => Timing::className($item['class'] ?? null) === '' ? null : Timing::className($item['class'] ?? null),
				'pos' => $int($item['position'] ?? null), 'of' => $int($item['position_of'] ?? null),
				'cpos' => $int($item['class_position'] ?? null), 'cof' => $int($item['class_of'] ?? null),
				'laps' => $int($item['laps'] ?? null), 'ac' => $aheadCar, 'am' => $aheadMs, 'bc' => $behindCar, 'bm' => $behindMs,
				'left' => $int($item['time_left_s'] ?? null, 10_000_000), 'togo' => $int($item['laps_to_go'] ?? null), 'at' => (int) $at,
			],
		);
		return true;
	}

	/** @var array<string, list<array>> */
	private array $raceEvents = [];

	/**
	 * The events an item is for, and the race its flags and standings are
	 * kept under (Timing::raceKey): by its `race` when that names an event's
	 * Race Monitor race, else by its `redmist_event`.
	 *
	 * @return array{0: list<array>, 1: ?string}
	 */
	private function eventsForItem(array $item): array {
		$events = $this->eventsForRace($item['race'] ?? null);
		if ($events) {
			return [$events, trim((string) $item['race'])];
		}
		$id = $item['redmist_event'] ?? null;
		if (!is_int($id) && !(is_string($id) && ctype_digit($id))) {
			return [[], null];
		}
		$id = (int) $id;
		if ($id <= 0 || $id > 4294967295) {
			return [[], null];
		}
		$events = $this->redmistEvents[$id] ??= $this->s->all(
			'SELECT e.id, e.start_date, e.end_date, e.race_monitor_race, e.redmist_event, COALESCE(t.timezone, tm.timezone) AS zone
			 FROM events e LEFT JOIN tracks t ON t.id = e.track_id AND (t.team_id = e.team_id OR t.is_shared = 1) JOIN teams tm ON tm.id = e.team_id
			 WHERE e.team_id = :team_id AND e.redmist_event = :id',
			['id' => $id],
		);
		return $events ? [$events, Timing::raceKey($events[0])] : [[], null];
	}

	/** @var array<int, list<array>> */
	private array $redmistEvents = [];

	/** This team's events whose Race Monitor race is $race. */
	private function eventsForRace(mixed $race): array {
		$race = is_scalar($race) ? trim((string) $race) : '';
		if ($race === '' || strlen($race) > 20) {
			return [];
		}
		return $this->raceEvents[$race] ??= $this->s->all(
			'SELECT e.id, e.start_date, e.end_date, COALESCE(t.timezone, tm.timezone) AS zone
			 FROM events e LEFT JOIN tracks t ON t.id = e.track_id AND (t.team_id = e.team_id OR t.is_shared = 1) JOIN teams tm ON tm.id = e.team_id
			 WHERE e.team_id = :team_id AND e.race_monitor_race = :race',
			['race' => $race],
		);
	}

	/** The entry of one of $events (that covers the moment) with this race number: its car, event and number. */
	private function entryFor(array $events, string $number, string $utc): ?array {
		foreach ($events as $e) {
			if ($number === '' || !Fill::eventCovers($e, (string) $e['zone'], $utc)) {
				continue;
			}
			$entry = $this->s->one(
				"SELECT en.asset_id FROM event_entries en JOIN assets a ON a.id = en.asset_id AND a.team_id = en.team_id
				 WHERE en.team_id = :team_id AND en.event_id = :event AND COALESCE(NULLIF(en.race_number, ''), a.default_number) = :number LIMIT 1",
				['event' => $e['id'], 'number' => $number],
			);
			if ($entry !== null) {
				return ['asset_id' => $entry['asset_id'], 'event_id' => $e['id'], 'number' => $number];
			}
		}
		return null;
	}
}
