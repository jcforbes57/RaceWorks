<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Uuid;

/**
 * A car's stream, run from RaceWorks (docs/stream.md).
 *
 * The stream host (overlay-server on zeus) polls GET /api/stream/{asset}
 * for the mode people asked for and posts its own status back. People set
 * the mode on the run sheet's Stream light or the car's Stream page; every
 * change bumps `seq` and is audited, and the host applies a mode only when
 * its seq is higher than the last it applied.
 */
final class Stream {
	public const MODES = ['hold' => 'Hold', 'arm' => 'Arm', 'auto' => 'Auto', 'live' => 'Live', 'idle' => 'Idle'];
	/**
	 * A status older than this is the host gone quiet: the page shows it dimmed.
	 * The host posts every 5 s and the run sheet's editor polls every 10 s, so
	 * this must stay above 2 x 5 + 10. Sent in every view; the pages use that
	 * copy, so there is one constant.
	 */
	public const STALE_S = 30;
	public const MAX_STATUS_BYTES = 8192;
	public const AUDIT_LIMIT = 50;
	public const AUDIT_TYPE = 'car_streams';

	public static function newKey(): string {
		return 'rws_' . bin2hex(random_bytes(24));
	}

	public static function keyHash(string $raw): string {
		return hash('sha256', $raw);
	}

	/** The stream record of a car, whoever's team: for the host, which authenticates by key. */
	public static function recordForHost(\RaceWorks\Core\Db $db, string $assetId): ?array {
		return Uuid::valid($assetId) ? $db->one('SELECT * FROM car_streams WHERE asset_id = :a', ['a' => $assetId]) : null;
	}

	public static function keyMatches(array $record, string $raw): bool {
		return $record['key_hash'] !== null && $raw !== '' && strlen($raw) <= 200 && hash_equals((string) $record['key_hash'], self::keyHash($raw));
	}

	/** Pull the key out of "Authorization: Bearer <key>". */
	public static function bearer(?string $header): string {
		return preg_match('/^Bearer\s+(\S+)\s*$/i', (string) $header, $m) ? $m[1] : '';
	}

	public static function iso(?string $utc): ?string {
		return $utc === null || $utc === '' ? null : gmdate('Y-m-d\TH:i:s\Z', strtotime($utc . ' UTC'));
	}

	/** The body of GET /api/stream/{asset}: what the host should be doing. */
	public static function desired(\RaceWorks\Core\Db $db, array $record): array {
		$who = $record['set_by'] === null ? null : $db->value('SELECT name FROM users WHERE id = :id', ['id' => $record['set_by']]);
		return [
			'v' => 1,
			'id' => $record['id'],
			'seq' => (int) $record['seq'],
			'mode' => $record['mode'],
			'arm_at_utc' => $record['mode'] === 'arm' ? self::iso($record['arm_at_utc']) : null,
			'set_by' => $who === false || $who === null ? null : (string) $who,
			'set_at_utc' => self::iso($record['set_at']),
		];
	}

	/**
	 * Keep the host's latest status as it sent it.
	 * @throws \InvalidArgumentException when the body is too big or isn't a JSON object
	 */
	public static function storeStatus(\RaceWorks\Core\Db $db, string $recordId, string $body): void {
		if (strlen($body) > self::MAX_STATUS_BYTES) {
			throw new \InvalidArgumentException('Status is over ' . self::MAX_STATUS_BYTES . ' bytes.');
		}
		$data = json_decode($body, true);
		if (!is_array($data) || array_is_list($data)) {
			throw new \InvalidArgumentException('Status must be a JSON object.');
		}
		$db->run('UPDATE car_streams SET status_json = :j, status_at = UTC_TIMESTAMP() WHERE id = :id', ['j' => $body, 'id' => $recordId]);
	}

	// ── People ──────────────────────────────────────────────────────────────

	public static function record(Scope $s, string $assetId): ?array {
		return $s->one('SELECT * FROM car_streams WHERE team_id = :team_id AND asset_id = :a', ['a' => $assetId]);
	}

	/**
	 * Why the host key must not be replaced right now, or null. A host that
	 * loses its key keeps its mode and could not be stopped from RaceWorks, so
	 * only a host seen on hold or idle (broadcast off), or one nothing was asked
	 * of, may lose it.
	 */
	public static function rotationBlock(?array $view): ?string {
		$age = $view['status_age_s'] ?? null;
		$fresh = $age !== null && $age <= self::STALE_S && is_array($view['status'] ?? null);
		$hint = ' Set Hold or Idle first, then make the new host key. (If the host has gone quiet, wait for it to report again.)';
		if ($fresh) {
			$mode = $view['status']['mode'] ?? null;
			$state = $view['status']['broadcast']['state'] ?? null;
			if (in_array($state, ['live', 'standby'], true)) {
				return 'The broadcast is ' . $state . '.' . $hint;
			}
			return in_array($mode, ['hold', 'idle'], true) ? null : 'The host is on ' . ($mode ?? 'an unknown mode') . ', and could go live later.' . $hint;
		}
		return in_array($view['mode'] ?? null, ['arm', 'auto', 'live'], true) ? 'There is no recent report from the host, and ' . $view['mode'] . ' is asked for.' . $hint : null;
	}

	/**
	 * Make the car's stream record if it has none, with a new host key; or
	 * replace the key of the one it has. Returns the raw key, to be shown once.
	 */
	public static function newHostKey(Scope $s, array $car): string {
		$raw = self::newKey();
		$hash = self::keyHash($raw);
		$record = self::record($s, $car['id']);
		if ($record === null) {
			$id = $s->insert('car_streams', ['asset_id' => $car['id'], 'key_hash' => $hash], false);
			$s->audit(self::AUDIT_TYPE, $id, 'create', ['key' => 'created', 'host' => 'zeus']);
		} else {
			$s->execute('UPDATE car_streams SET key_hash = :h, updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id', ['h' => $hash, 'id' => $record['id']]);
			$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['key' => 'rotated']);
		}
		return $raw;
	}

	/**
	 * The time zone an arm time is typed in: the track's zone of the car's event
	 * that is on now (or within a day of it), else the team's.
	 */
	public static function zoneFor(Scope $s, string $assetId): string {
		$zone = $s->value(
			'SELECT t.timezone FROM event_entries en JOIN events e ON e.id = en.event_id AND e.team_id = en.team_id JOIN tracks t ON t.id = e.track_id AND t.team_id = e.team_id
			 WHERE en.team_id = :team_id AND en.asset_id = :a AND t.timezone IS NOT NULL AND t.timezone <> \'\'
			   AND e.start_date <= DATE_ADD(UTC_DATE(), INTERVAL 1 DAY) AND e.end_date >= DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
			 ORDER BY e.start_date DESC LIMIT 1',
			['a' => $assetId],
		);
		return is_string($zone) && $zone !== '' ? $zone : (string) $s->value('SELECT timezone FROM teams WHERE id = :team_id');
	}

	/**
	 * Ask the host for a mode: bumps seq and writes the audit entry.
	 * $armAtLocal is a datetime-local value ("2026-12-07T07:00") in $zone, for arm.
	 * @return array the new record
	 * @throws \InvalidArgumentException with the reason when the request is refused
	 */
	public static function setMode(Scope $s, string $assetId, string $mode, ?string $armAtLocal, string $zone, bool $confirmedLive, ?string $userId, ?int $nowTs = null): array {
		if (!isset(self::MODES[$mode])) {
			throw new \InvalidArgumentException('Unknown mode.');
		}
		$armUtc = null;
		if ($mode === 'arm') {
			$armUtc = Time::toUtc($armAtLocal, $zone);
			if ($armUtc === null) {
				throw new \InvalidArgumentException('Arm needs a time, as "' . Time::abbreviation($zone) . '" local time.');
			}
			if (strtotime($armUtc . ' UTC') <= ($nowTs ?? time())) {
				throw new \InvalidArgumentException('That arm time has already passed.');
			}
		}
		if ($mode === 'live' && !$confirmedLive) {
			throw new \InvalidArgumentException('Going live needs confirming.');
		}
		return (array) $s->transaction(function () use ($s, $assetId, $mode, $armUtc, $userId) {
			$before = $s->one('SELECT * FROM car_streams WHERE team_id = :team_id AND asset_id = :a FOR UPDATE', ['a' => $assetId]);
			if ($before === null) {
				throw new \InvalidArgumentException('This car has no stream set up yet.');
			}
			$now = gmdate('Y-m-d H:i:s');
			$seq = (int) $before['seq'] + 1;
			$s->execute(
				'UPDATE car_streams SET mode = :mode, arm_at_utc = :arm, seq = :seq, set_by = :by, set_at = :at, updated_at = :at WHERE id = :id AND team_id = :team_id',
				['mode' => $mode, 'arm' => $armUtc, 'seq' => $seq, 'by' => $userId, 'at' => $now, 'id' => $before['id']],
			);
			$s->audit(self::AUDIT_TYPE, $before['id'], 'update', array_filter([
				'mode' => [$before['mode'], $mode],
				'arm_at_utc' => $armUtc === null && $before['arm_at_utc'] === null ? null : [$before['arm_at_utc'], $armUtc],
				'seq' => [(int) $before['seq'], $seq],
			], fn ($v) => $v !== null));
			return $s->find('car_streams', $before['id']);
		});
	}

	/** The last $limit stream audit entries of the record, newest first, with who did them. */
	public static function auditEntries(Scope $s, string $recordId, int $limit = self::AUDIT_LIMIT): array {
		$rows = $s->all(
			'SELECT a.action, a.changes, a.created_at, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.team_id = :team_id AND a.entity_type = :type AND a.entity_id = :id ORDER BY a.created_at DESC, a.id DESC LIMIT ' . (int) $limit,
			['type' => self::AUDIT_TYPE, 'id' => $recordId],
		);
		foreach ($rows as &$r) {
			$r['changes'] = json_decode((string) $r['changes'], true) ?: [];
		}
		return $rows;
	}

	/** One audit entry in words: "mode hold → arm at 7:00 AM EST (seq 4)", "host key created". */
	public static function describeAudit(array $entry, string $zone): string {
		$c = $entry['changes'];
		if (isset($c['key'])) {
			return 'host key ' . $c['key'];
		}
		if (!isset($c['mode'])) {
			return 'changed';
		}
		$text = 'mode ' . $c['mode'][0] . ' → ' . $c['mode'][1];
		$arm = $c['arm_at_utc'][1] ?? null;
		if ($c['mode'][1] === 'arm' && $arm) {
			$text .= ' at ' . Time::local($arm, $zone, 'D g:i A T');
		}
		return $text . (isset($c['seq']) ? ' (seq ' . $c['seq'][1] . ')' : '');
	}

	// ── What the pages show ─────────────────────────────────────────────────

	/**
	 * The host's status reduced to the fields the pages show (nothing else it
	 * may have sent gets through), or null when it never posted one.
	 */
	public static function summary(?string $json): ?array {
		$d = $json === null ? null : json_decode($json, true);
		if (!is_array($d)) {
			return null;
		}
		$str = fn ($v, int $max = 40) => is_string($v) ? mb_substr($v, 0, $max) : null;
		$num = fn ($v) => is_int($v) || is_float($v) ? $v : null;
		$bool = fn ($v) => is_bool($v) ? $v : null;
		$b = is_array($d['broadcast'] ?? null) ? $d['broadcast'] : [];
		$car = is_array($d['car_feed'] ?? null) ? $d['car_feed'] : [];
		$yt = is_array($d['youtube'] ?? null) ? $d['youtube'] : [];
		$pf = is_array($d['program_feed'] ?? null) ? $d['program_feed'] : [];
		return [
			'applied_seq' => is_int($d['applied_seq'] ?? null) ? $d['applied_seq'] : null,
			'mode' => $str($d['mode'] ?? null, 20),
			'mode_set_by' => $str($d['mode_set_by'] ?? null, 80),
			'broadcast' => ['state' => $str($b['state'] ?? null, 10), 'since_utc' => $str($b['since_utc'] ?? null), 'arm_at_utc' => $str($b['arm_at_utc'] ?? null), 'arm_expires_utc' => $str($b['arm_expires_utc'] ?? null)],
			'car_feed' => ['up' => $bool($car['up'] ?? null), 'last_frame_utc' => $str($car['last_frame_utc'] ?? null)],
			'youtube' => ['connected' => $bool($yt['connected'] ?? null), 'fps' => $num($yt['fps'] ?? null), 'kbps' => $num($yt['kbps'] ?? null)],
			'program_feed' => ['enabled' => $bool($pf['enabled'] ?? null), 'readers' => is_int($pf['readers'] ?? null) ? $pf['readers'] : null],
		];
	}

	/**
	 * Everything the run sheet's Stream light and the Stream page need about a
	 * car's stream, or null when it has none. Keys and the raw status stay out.
	 */
	public static function view(Scope $s, array $record, ?int $nowTs = null): array {
		$now = $nowTs ?? time();
		$car = $s->find('assets', $record['asset_id']);
		$who = $record['set_by'] === null ? null : $s->db()->value('SELECT name FROM users WHERE id = :id', ['id' => $record['set_by']]);
		$zone = self::zoneFor($s, $record['asset_id']);
		$at = $record['status_at'] === null ? null : strtotime($record['status_at'] . ' UTC');
		return [
			'asset_id' => $record['asset_id'],
			'car' => $car['default_number'] && $car['default_number'] !== $car['nickname'] ? '#' . $car['default_number'] . ' · ' . $car['nickname'] : ($car['default_number'] ? '#' . $car['default_number'] : $car['nickname']),
			'host' => $record['host_name'],
			'live_url' => $car['live_youtube_url'] ?: null,
			'mode' => $record['mode'],
			'seq' => (int) $record['seq'],
			'arm_at_utc' => self::iso($record['arm_at_utc']),
			'arm_local' => $record['arm_at_utc'] === null ? '' : Time::inputValue($record['arm_at_utc'], $zone),
			'zone' => $zone,
			'zone_abbr' => Time::abbreviation($zone, $record['arm_at_utc']),
			'set_by' => $who === false || $who === null ? null : (string) $who,
			'set_at_utc' => self::iso($record['set_at']),
			'has_key' => $record['key_hash'] !== null,
			'status' => self::summary($record['status_json']),
			'status_age_s' => $at === null ? null : max(0, $now - $at),
			'stale_s' => self::STALE_S,
			'page' => '/assets/' . $record['asset_id'] . '/stream',
		];
	}

	/** The Stream light's data for a run sheet: its car's stream, or null when the car has none. */
	public static function forPlan(Scope $s, array $plan): ?array {
		if (empty($plan['entry_id'])) {
			return null;
		}
		$record = $s->one(
			'SELECT cs.* FROM event_entries en JOIN car_streams cs ON cs.asset_id = en.asset_id AND cs.team_id = en.team_id WHERE en.id = :entry AND en.team_id = :team_id',
			['entry' => $plan['entry_id']],
		);
		return $record === null ? null : self::view($s, $record);
	}
}
