<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Uuid;
use RaceWorks\Telemetry\Convert;

/**
 * The car's Sentinel (in-car video) settings, read and applied by the
 * podium-tap bridge (docs/stream.md "Sentinel"; podium-tap
 * docs/raceworks-api.md section 6).
 *
 * The bridge holds the Sentinel login and the wanted values; RaceWorks keeps
 * the latest `sentinel` entry of its status report per car, shows want / have
 * per setting, and queues Check now and Apply for it in GET /api/bridge, like
 * the fuel commands. Only the bridge whose report carries the car's Sentinel
 * is offered its commands, and only its acks count.
 */
final class Sentinel {
	public const KINDS = ['sentinel_check' => 'Check now', 'sentinel_apply' => 'Apply'];
	public const STATES = ['ok', 'drift', 'login_failed', 'error', 'unknown'];
	/** A read older than this is shown as stale: 3 x the bridge's default check_s (300 s). */
	public const STALE_S = 900;
	/** Where someone presses Start after a save. */
	public const START_URL = 'https://scc.candelaria-racing.com/';
	private const MESSAGE_MAX = 250;
	/** Standing: speed under 1 mph on every sample of the last 30 s, the latest under 10 s old, no gap over 5 s. */
	private const STAND_S = 30;
	private const STAND_FRESH_S = 10;
	private const STAND_GAP_S = 5;
	private const STAND_MPH = 1.0;
	/** A latest sample further ahead of the server's clock than this (the device's clock runs fast) can't be judged. */
	private const STAND_AHEAD_S = 2;
	/** Idle: no telemetry from the car for this long. */
	private const IDLE_S = 600;
	private const MAX_SETTINGS = 40;

	// ── From the bridge ─────────────────────────────────────────────────────

	/**
	 * Keep each `sentinel` entry of a status report for its car (one of this
	 * team's), reduced by clean(). Entries for no car or another team's are dropped.
	 */
	public static function store(Scope $s, mixed $entries, string $bridgeId): void {
		if (!is_array($entries) || !array_is_list($entries)) {
			return;
		}
		foreach (array_slice($entries, 0, 20) as $e) {
			$assetId = is_array($e) ? ($e['asset_id'] ?? null) : null;
			if (!is_string($assetId) || !Uuid::valid($assetId) || $s->value("SELECT id FROM assets WHERE team_id = :team_id AND id = :id AND kind = 'car'", ['id' => $assetId]) === null) {
				continue;
			}
			$s->execute(
				'INSERT INTO sentinel_status (id, team_id, asset_id, bridge_id, status_json, received_at, created_at, updated_at)
				 VALUES (:id, :team_id, :asset, :bridge, :json, UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP())
				 ON DUPLICATE KEY UPDATE bridge_id = VALUES(bridge_id), status_json = VALUES(status_json), received_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP()',
				['id' => Uuid::v7(), 'asset' => $assetId, 'bridge' => $bridgeId, 'json' => json_encode(self::clean($e), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE)],
			);
		}
	}

	/**
	 * An entry reduced to the fields the pages show, each of its type; strings
	 * capped and any rtmp URL's last path segment (its stream key) masked, in
	 * case a bridge ever sent one unredacted.
	 */
	public static function clean(array $e): array {
		$str = fn ($v, int $max = 200) => is_string($v) ? self::mask(mb_substr($v, 0, $max)) : null;
		$val = fn ($v) => is_string($v) ? self::mask(mb_substr($v, 0, 200)) : (is_bool($v) || is_int($v) || is_float($v) ? $v : null);
		$ms = fn ($v) => is_int($v) && $v > 946684800000 && $v < 4102444800000 ? $v : null;
		$settings = [];
		foreach (is_array($e['settings'] ?? null) && array_is_list($e['settings']) ? array_slice($e['settings'], 0, self::MAX_SETTINGS) : [] as $row) {
			if (is_array($row) && is_string($row['key'] ?? null) && $row['key'] !== '') {
				$settings[] = ['key' => mb_substr($row['key'], 0, 60), 'label' => $str($row['label'] ?? null, 60) ?? mb_substr($row['key'], 0, 60),
					'ok' => is_bool($row['ok'] ?? null) ? $row['ok'] : null, 'want' => $val($row['want'] ?? null), 'have' => $val($row['have'] ?? null)];
			}
		}
		$dev = is_array($e['device'] ?? null) ? $e['device'] : null;
		$apply = is_array($e['last_apply'] ?? null) ? $e['last_apply'] : null;
		$state = $e['state'] ?? null;
		return [
			'number' => $str($e['number'] ?? null, 20),
			'serial' => $str($e['serial'] ?? null, 40),
			'state' => in_array($state, self::STATES, true) ? $state : 'unknown',
			'checked_utc' => $ms($e['checked_utc'] ?? null),
			'error' => $str($e['error'] ?? null, 300),
			'settings' => $settings,
			'system_operations' => $str($e['system_operations'] ?? null, 20),
			'start_needed' => ($e['start_needed'] ?? null) === true,
			'device' => $dev === null ? null : ['status' => $str($dev['status'] ?? null, 40), 'last_seen_utc' => $ms($dev['last_seen_utc'] ?? null),
				'frames_streamed' => is_int($dev['frames_streamed'] ?? null) ? $dev['frames_streamed'] : null],
			'last_apply' => $apply === null ? null : ['utc' => $ms($apply['utc'] ?? null), 'result' => in_array($apply['result'] ?? null, ['applied', 'failed'], true) ? $apply['result'] : null,
				'changed' => array_values(array_filter(array_map(fn ($k) => is_string($k) ? mb_substr($k, 0, 60) : null, is_array($apply['changed'] ?? null) ? array_slice($apply['changed'], 0, self::MAX_SETTINGS) : []))),
				'backup' => $str($apply['backup'] ?? null, 120)],
		];
	}

	/** "rtmp://host:1935/live2/abc" → "rtmp://host:1935/live2/•••": a stream key never reaches a page. */
	public static function mask(string $text): string {
		return (string) preg_replace('#(rtmps?://[^\s/]+(?:/[^\s/]+)*/)[^\s/]+#i', '$1•••', $text);
	}

	/** The car's latest Sentinel entry with its bridge and receive time, or null when no bridge has reported one. */
	public static function status(Scope $s, string $assetId): ?array {
		$row = $s->one('SELECT bridge_id, status_json, received_at FROM sentinel_status WHERE team_id = :team_id AND asset_id = :a', ['a' => $assetId]);
		if ($row === null) {
			return null;
		}
		return (json_decode((string) $row['status_json'], true) ?: []) + ['bridge_id' => $row['bridge_id'], 'received_at' => $row['received_at']];
	}

	// ── Check now and Apply ─────────────────────────────────────────────────

	/**
	 * Queue a Check now or an Apply for the bridge that reports the car's
	 * Sentinel. A repeat of the newest pending command (same kind, same
	 * confirmation) is that command, not a second one. Apply needs the latest
	 * read to show drift. Audited on the car's stream when it has one.
	 * @return string the command's id
	 * @throws \InvalidArgumentException with the reason when refused
	 */
	public static function command(Scope $s, string $assetId, string $kind, bool $confirmStreamRisk, ?string $userId): string {
		if (!isset(self::KINDS[$kind])) {
			throw new \InvalidArgumentException('Unknown Sentinel command.');
		}
		$status = self::status($s, $assetId);
		if ($status === null) {
			throw new \InvalidArgumentException('No bridge reports this car\'s Sentinel yet (it needs a [sentinel] table in its config).');
		}
		if ($kind === 'sentinel_apply' && $status['state'] !== 'drift') {
			throw new \InvalidArgumentException('Nothing to apply: the last read did not show Sentinel differing from what is wanted. Check now first.');
		}
		$risk = $kind === 'sentinel_apply' && $confirmStreamRisk;
		if ($kind === 'sentinel_apply' && !$risk && Stream::carFeedUp(Stream::record($s, $assetId))) {
			throw new \InvalidArgumentException('The car\'s stream is up: saving Sentinel may stop it mid-session. Confirm that to apply.');
		}
		return (string) $s->transaction(function () use ($s, $assetId, $kind, $risk, $userId) {
			$s->one("SELECT id FROM assets WHERE team_id = :team_id AND id = :id FOR UPDATE", ['id' => $assetId]);
			self::expire($s);
			$newest = $s->one(
				"SELECT id, kind, confirm_stream_risk FROM sentinel_commands WHERE team_id = :team_id AND asset_id = :a AND status = 'pending' ORDER BY created_at DESC, id DESC LIMIT 1",
				['a' => $assetId],
			);
			if ($newest !== null && $newest['kind'] === $kind && (bool) $newest['confirm_stream_risk'] === $risk) {
				return $newest['id'];
			}
			$id = $s->insert('sentinel_commands', [
				'asset_id' => $assetId, 'kind' => $kind, 'confirm_stream_risk' => $risk ? 1 : 0, 'status' => 'pending', 'created_by' => $userId,
				'created_at' => Convert::nowDt(),
			], false);
			$stream = Stream::record($s, $assetId);
			$changes = ['sentinel' => $kind === 'sentinel_apply' ? 'apply' : 'check'] + ($risk ? ['confirm_stream_risk' => true] : []);
			$s->audit($stream === null ? 'sentinel_commands' : Stream::AUDIT_TYPE, $stream === null ? $id : $stream['id'], $stream === null ? 'create' : 'update', $changes);
			return $id;
		});
	}

	/**
	 * Mark the commands nobody acked in time as expired (the bridge refuses one
	 * older than 3 minutes when it starts on it, but one it started can be acked
	 * later: ack() still records that).
	 */
	public static function expire(Scope $s): void {
		$s->execute(
			"UPDATE sentinel_commands SET status = 'expired', message = 'Expired, press again: the bridge did not pick this up (is it running?).', updated_at = UTC_TIMESTAMP()
			 WHERE team_id = :team_id AND status = 'pending' AND created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL " . FuelCommands::STALE_S . ' SECOND)',
		);
	}

	/**
	 * The pending commands by car, oldest first, for the bridge `$bridgeId`:
	 * only for cars whose Sentinel it reported last.
	 * @return array<string, list<array>>
	 */
	public static function pendingByCar(Scope $s, ?string $bridgeId): array {
		self::expire($s);
		$out = [];
		foreach ($s->all(
			"SELECT c.id, c.asset_id, c.kind, c.confirm_stream_risk, c.created_at FROM sentinel_commands c
			 JOIN sentinel_status st ON st.asset_id = c.asset_id AND st.team_id = c.team_id
			 WHERE c.team_id = :team_id AND c.status = 'pending' AND st.bridge_id = :bridge ORDER BY c.created_at, c.id",
			['bridge' => (string) $bridgeId],
		) as $r) {
			$out[$r['asset_id']][] = ['id' => $r['id'], 'kind' => $r['kind'], 'created_utc' => Convert::dtToMs($r['created_at'])]
				+ ($r['kind'] === 'sentinel_apply' ? ['confirm_stream_risk' => (bool) $r['confirm_stream_risk']] : []);
		}
		return $out;
	}

	/**
	 * Record the bridge's acks of Sentinel commands: a pending or expired one of
	 * this team, once, from the car's Sentinel bridge. A late one (after expiry)
	 * says so: "Expired, then applied at 18:59:03 UTC: …". Messages are masked,
	 * then cut to fit.
	 */
	public static function ack(Scope $s, mixed $acks, string $bridgeId): void {
		Bridge::storeAcks(Bridge::acks($acks, self::MESSAGE_MAX, fn (string $m) => self::mask($m)), function (array $a) use ($s, $bridgeId) {
			$was = $s->value(
				"SELECT c.status FROM sentinel_commands c JOIN sentinel_status st ON st.asset_id = c.asset_id AND st.team_id = c.team_id
				 WHERE c.team_id = :team_id AND c.id = :id AND c.status IN ('pending', 'expired') AND st.bridge_id = :bridge",
				['id' => $a['id'], 'bridge' => $bridgeId],
			);
			if ($was === null) {
				return;
			}
			$message = $a['message'];
			if ($was === 'expired') {
				$late = 'Expired, then ' . $a['status'] . ' at ' . substr($a['at'], 11, 8) . ' UTC';
				$message = mb_substr($message === null ? $late : $late . ': ' . $message, 0, self::MESSAGE_MAX);
			}
			$s->execute(
				"UPDATE sentinel_commands SET status = :status, message = :message, applied_at = :at, updated_at = UTC_TIMESTAMP()
				 WHERE team_id = :team_id AND id = :id AND status = :was",
				['status' => $a['status'], 'message' => $message, 'at' => $a['at'], 'id' => $a['id'], 'was' => $was],
			);
		});
	}

	// ── What the pages show ─────────────────────────────────────────────────

	/**
	 * Everything the Stream page's Sentinel section and the Stream light need,
	 * or null when no bridge reports the car's Sentinel.
	 */
	public static function view(Scope $s, string $assetId, ?int $nowTs = null): ?array {
		$st = self::status($s, $assetId);
		if ($st === null) {
			return null;
		}
		$now = $nowTs ?? time();
		self::expire($s);
		$commands = $s->all(
			'SELECT c.kind, c.status, c.message, c.confirm_stream_risk, c.created_at, c.applied_at, u.name AS by_name FROM sentinel_commands c LEFT JOIN users u ON u.id = c.created_by
			 WHERE c.team_id = :team_id AND c.asset_id = :a ORDER BY c.created_at DESC, c.id DESC LIMIT 5',
			['a' => $assetId],
		);
		$lastApply = null;
		foreach ($commands as $c) {
			if ($c['kind'] === 'sentinel_apply') {
				$lastApply = $c;
				break;
			}
		}
		$checkedAge = $st['checked_utc'] === null ? null : max(0, $now - intdiv((int) $st['checked_utc'], 1000));
		$iso = fn (?int $ms) => $ms === null ? null : gmdate('Y-m-d\TH:i:s\Z', intdiv($ms, 1000));
		return [
			'state' => $st['state'],
			'serial' => $st['serial'],
			'checked_utc' => $iso($st['checked_utc']),
			'checked_age_s' => $checkedAge,
			'stale' => $checkedAge === null || $checkedAge > self::STALE_S,
			'stale_s' => self::STALE_S,
			'error' => $st['error'],
			'settings' => $st['settings'],
			'drift' => count(array_filter($st['settings'], fn ($r) => $r['ok'] === false)),
			'start_needed' => $st['start_needed'],
			'start_url' => self::START_URL,
			'device' => $st['device'] === null ? null : ['status' => $st['device']['status'], 'last_seen_utc' => $iso($st['device']['last_seen_utc']), 'frames_streamed' => $st['device']['frames_streamed']],
			'last_apply' => $st['last_apply'] === null ? null : ['utc' => $iso($st['last_apply']['utc']), 'result' => $st['last_apply']['result'], 'changed' => $st['last_apply']['changed']],
			'commands' => array_map(fn ($c) => [
				'kind' => $c['kind'], 'label' => self::KINDS[$c['kind']] ?? $c['kind'], 'status' => $c['status'], 'message' => $c['message'],
				'confirm_stream_risk' => (bool) $c['confirm_stream_risk'], 'by' => $c['by_name'],
				'created_utc' => gmdate('Y-m-d\TH:i:s\Z', intdiv(Convert::dtToMs($c['created_at']), 1000)),
			], $commands),
			'pending' => array_values(array_unique(array_column(array_filter($commands, fn ($c) => $c['status'] === 'pending'), 'kind'))),
			'motion' => self::motion($s, $assetId, $now * 1000),
			// The bridge refused the last Apply, sent without the stream-risk confirmation, as the car may be moving: offer it with one.
			'apply_needs_confirm' => $lastApply !== null && $lastApply['status'] === 'failed' && !(bool) $lastApply['confirm_stream_risk']
				&& stripos((string) $lastApply['message'], 'moving') !== false,
		];
	}

	/**
	 * What the car's telemetry says about it moving, for whether Apply must
	 * warn about the stream: 'standing' (every sample of the last 30 s under
	 * 1 mph, the latest under 10 s old, none more than 5 s apart), 'idle' (no
	 * telemetry for over 10 min: whether the car is stopped is then for the
	 * stream status to say), or null when it can't tell (moving, a gap, no
	 * speed channel, a latest sample over 2 s in the future). Null means warn. The bridge checks again for itself.
	 */
	public static function motion(Scope $s, string $assetId, int $nowMs): ?string {
		$session = $s->one('SELECT id, channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :a ORDER BY last_seen_at DESC LIMIT 1', ['a' => $assetId]);
		$latest = $session === null ? null : $s->value('SELECT MAX(at) FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s', ['s' => $session['id']]);
		$latestMs = $latest === null ? null : Time::dbMs((string) $latest);
		if ($latestMs === null || $nowMs - $latestMs > self::IDLE_S * 1000) {
			return 'idle';
		}
		if ($nowMs - $latestMs > self::STAND_FRESH_S * 1000 || $latestMs - $nowMs > self::STAND_AHEAD_S * 1000) {
			return null;
		}
		$ch = Live::channels(json_decode((string) $session['channels_json'], true) ?: []);
		if ($ch['speed'] === null) {
			return null;
		}
		$from = $latestMs - self::STAND_S * 1000;
		$rows = $s->all(
			'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at >= :from ORDER BY at',
			['s' => $session['id'], 'from' => gmdate('Y-m-d H:i:s', intdiv($from - self::STAND_GAP_S * 1000, 1000))],
		);
		$prev = null;
		foreach ($rows as $r) {
			$at = Time::dbMs((string) $r['at']);
			$v = (json_decode((string) $r['data_json'], true) ?: [])[$ch['speed']] ?? null;
			if (!is_numeric($v) || abs((float) $v * $ch['speed_to_mph']) >= self::STAND_MPH) {
				return null;
			}
			if ($prev === null ? $at > $from : $at - $prev > self::STAND_GAP_S * 1000) {
				return null;
			}
			$prev = $at;
		}
		return $prev === null ? null : 'standing';
	}

	/** One audit entry in words, or null when it isn't a Sentinel one. */
	public static function describeAudit(array $changes): ?string {
		$kind = $changes['sentinel'] ?? null;
		if (!is_string($kind)) {
			return null;
		}
		return $kind === 'apply' ? 'Sentinel Apply sent' . (!empty($changes['confirm_stream_risk']) ? ' (stream risk confirmed)' : '') : 'Sentinel Check now sent';
	}
}
