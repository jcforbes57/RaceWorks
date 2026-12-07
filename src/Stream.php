<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Crypto;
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
	/** Pull feeds a car may have at once (revoked ones don't count), and readers per feed. */
	public const MAX_FEEDS = 5;
	public const FEED_MAX_READERS = 2;
	/** What a YouTube stream key may look like: it goes into the host's config.env as it is. */
	private const YOUTUBE_KEY = '/^[A-Za-z0-9_.-]{8,128}$/';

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
			'config_seq' => (int) $record['config_seq'],
		];
	}

	/**
	 * The body of GET /api/stream/{asset}/config: the settings the host makes
	 * true (docs/stream.md "Settings"). The only place the YouTube key and the
	 * feed paths are decrypted for sending; it goes to the host alone.
	 */
	public static function hostConfig(\RaceWorks\Core\Db $db, array $record): array {
		$car = $db->one('SELECT live_look, live_layout FROM assets WHERE id = :id', ['id' => $record['asset_id']]) ?? ['live_look' => null, 'live_layout' => null];
		$feeds = [];
		foreach ($db->all('SELECT id, name, path_enc FROM car_stream_feeds WHERE stream_id = :s AND revoked_at IS NULL ORDER BY created_at, id', ['s' => $record['id']]) as $f) {
			$path = Crypto::decrypt($f['path_enc']);
			if ($path !== null) {
				$feeds[] = ['id' => $f['id'], 'name' => $f['name'], 'path' => $path, 'max_readers' => self::FEED_MAX_READERS];
			}
		}
		$layout = Live::layout($car);
		return [
			'v' => 1,
			'id' => $record['id'],
			'config_seq' => (int) $record['config_seq'],
			'youtube' => ['key' => Crypto::decrypt($record['youtube_key_enc']), 'set_at_utc' => self::iso($record['youtube_key_set_at'])],
			'pull_feeds' => $feeds,
			'overlay' => ['look' => Live::look($car), 'layout' => $layout ?: null],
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
		$fresh = self::freshStatus($view) !== null;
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

	/** The host's status when it is recent enough to go by, else null. */
	public static function freshStatus(?array $view): ?array {
		$age = $view['status_age_s'] ?? null;
		return $age !== null && $age <= self::STALE_S && is_array($view['status'] ?? null) ? $view['status'] : null;
	}

	/** Whether the host's status, reported within STALE_S, shows the car feed up. */
	public static function carFeedUp(?array $record, ?int $nowTs = null): bool {
		if ($record === null || $record['status_at'] === null || ($nowTs ?? time()) - strtotime($record['status_at'] . ' UTC') > self::STALE_S) {
			return false;
		}
		return (self::summary($record['status_json'])['car_feed']['up'] ?? null) === true;
	}

	/** Whether the host's recent status shows the broadcast live or standing by. */
	public static function onAir(?array $view): bool {
		return in_array(self::freshStatus($view)['broadcast']['state'] ?? null, ['live', 'standby'], true);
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

	// ── Settings the host makes true: YouTube key, pull feeds, overlay ─────

	private static function bumpConfig(Scope $s, string $recordId): void {
		$s->execute('UPDATE car_streams SET config_seq = config_seq + 1, updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id', ['id' => $recordId]);
	}

	/**
	 * Set or replace the car's YouTube stream key. It is stored encrypted and
	 * never shown again; the audit says only that it was set or replaced.
	 * $onAir: the host reports the broadcast live or standing by. Setting or
	 * replacing the key then restarts the encoder (a short drop: the host swaps
	 * to a key it is sent whenever it differs from its own), so it needs confirming.
	 * @throws \InvalidArgumentException with the reason when the key is refused
	 */
	public static function setYoutubeKey(Scope $s, array $record, #[\SensitiveParameter] string $key, ?string $userId, bool $onAir, bool $confirmed): void {
		$key = trim($key);
		if (!preg_match(self::YOUTUBE_KEY, $key)) {
			throw new \InvalidArgumentException('That doesn\'t look like a YouTube stream key: paste the key from YouTube Studio (Go live → Stream key), 8 to 128 letters, numbers, dashes, dots or underscores, no spaces.');
		}
		$replacing = $record['youtube_key_enc'] !== null;
		if ($onAir && !$confirmed) {
			throw new \InvalidArgumentException('The broadcast is on air: ' . ($replacing ? 'replacing' : 'setting') . ' the key restarts the encoder, a short drop on YouTube. Confirm to go ahead.');
		}
		$s->transaction(function () use ($s, $record, $key, $userId, $replacing) {
			$s->execute(
				'UPDATE car_streams SET youtube_key_enc = :k, youtube_key_set_by = :by, youtube_key_set_at = UTC_TIMESTAMP(), config_seq = config_seq + 1, updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id',
				['k' => Crypto::encrypt($key), 'by' => $userId, 'id' => $record['id']],
			);
			$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['youtube_key' => $replacing ? 'replaced' : 'set']);
		});
	}

	/** Whether a stored YouTube key can still be decrypted (it can't after the app key changes). */
	public static function youtubeKeyReadable(array $record): bool {
		return $record['youtube_key_enc'] === null || Crypto::decrypt($record['youtube_key_enc']) !== null;
	}

	/**
	 * The car's YouTube watch link (assets.live_youtube_url, which the public
	 * live page embeds). Blank clears it; one without its scheme (as rw.js
	 * sends it) gets https:// back.
	 * @throws \InvalidArgumentException when it is not a web address
	 */
	public static function setWatchUrl(Scope $s, string $assetId, string $url): void {
		$url = trim($url);
		$clean = $url === '' ? null : \RaceWorks\Core\Form::webAddress($url);
		if ($url !== '' && ($clean === null || strlen($clean) > 255)) {
			throw new \InvalidArgumentException('Paste the stream\'s web address, e.g. https://www.youtube.com/live/… (up to 255 characters).');
		}
		$s->update('assets', $assetId, ['live_youtube_url' => $clean]);
		Live::forget($assetId);
	}

	/** A new secret feed path: "pgm-" and 32 of A-Z a-z 0-9 _ - (what the host's MediaMTX config allows). */
	public static function newFeedPath(): string {
		return 'pgm-' . rtrim(strtr(base64_encode(random_bytes(24)), '+/', '-_'), '=');
	}

	/**
	 * The car's pull feeds, live ones first, with who made and revoked them, and
	 * whether a live one's path can still be decrypted (`readable`: after an
	 * app_key change it can't, the host is not sent it, and it needs a new
	 * link). Never their paths.
	 */
	public static function feeds(Scope $s, string $recordId): array {
		$rows = $s->all(
			'SELECT f.id, f.name, f.for_whom, f.path_enc, f.created_at, f.link_replaced_at, f.revoked_at, cu.name AS created_by_name, ru.name AS revoked_by_name
			 FROM car_stream_feeds f LEFT JOIN users cu ON cu.id = f.created_by LEFT JOIN users ru ON ru.id = f.revoked_by
			 WHERE f.team_id = :team_id AND f.stream_id = :s ORDER BY f.revoked_at IS NOT NULL, f.revoked_at DESC, f.created_at, f.id',
			['s' => $recordId],
		);
		foreach ($rows as &$r) {
			$r['readable'] = $r['revoked_at'] !== null || Crypto::decrypt($r['path_enc']) !== null;
			unset($r['path_enc']);
		}
		return $rows;
	}

	/** How many live feeds can't be decrypted any more (they need a new link). */
	public static function unreadableFeeds(Scope $s, string $recordId): int {
		$n = 0;
		foreach ($s->column('SELECT path_enc FROM car_stream_feeds WHERE team_id = :team_id AND stream_id = :s AND revoked_at IS NULL', ['s' => $recordId]) as $enc) {
			$n += Crypto::decrypt($enc) === null ? 1 : 0;
		}
		return $n;
	}

	/**
	 * Make a pull feed with a new secret path.
	 * @return string the feed's id
	 * @throws \InvalidArgumentException with the reason when it is refused
	 */
	public static function createFeed(Scope $s, array $record, string $name, string $forWhom, ?string $userId): string {
		$name = trim($name);
		$forWhom = trim($forWhom);
		if ($name === '' || mb_strlen($name) > 60) {
			throw new \InvalidArgumentException('Give the feed a name (up to 60 characters), e.g. who it is for.');
		}
		if (mb_strlen($forWhom) > 120) {
			throw new \InvalidArgumentException('"For" is up to 120 characters.');
		}
		return (string) $s->transaction(function () use ($s, $record, $name, $forWhom, $userId) {
			$s->one('SELECT id FROM car_streams WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $record['id']]);
			$live = (int) $s->value('SELECT COUNT(*) FROM car_stream_feeds WHERE team_id = :team_id AND stream_id = :s AND revoked_at IS NULL', ['s' => $record['id']]);
			if ($live >= self::MAX_FEEDS) {
				throw new \InvalidArgumentException('A car can have ' . self::MAX_FEEDS . ' pull feeds at once. Revoke one first.');
			}
			$id = $s->insert('car_stream_feeds', [
				'stream_id' => $record['id'], 'name' => $name, 'for_whom' => $forWhom === '' ? null : $forWhom,
				'path_enc' => Crypto::encrypt(self::newFeedPath()), 'created_by' => $userId,
			], false);
			self::bumpConfig($s, $record['id']);
			// "For" may hold contact details, which only editors see: it stays out of the log.
			$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['feed' => 'created', 'name' => $name]);
			return $id;
		});
	}

	/**
	 * A live (not revoked) feed of the record, or the reason there is none.
	 * $lock: read it FOR UPDATE (inside the caller's transaction), so a replace
	 * and a revoke of the same feed run one after the other.
	 */
	private static function liveFeed(Scope $s, array $record, string $feedId, bool $lock = false): array {
		$feed = $s->one('SELECT * FROM car_stream_feeds WHERE team_id = :team_id AND stream_id = :s AND id = :id' . ($lock ? ' FOR UPDATE' : ''), ['s' => $record['id'], 'id' => $feedId]);
		if ($feed === null) {
			throw new \InvalidArgumentException('No such pull feed.');
		}
		if ($feed['revoked_at'] !== null) {
			throw new \InvalidArgumentException('That pull feed is revoked.');
		}
		return $feed;
	}

	/** Give a feed a new secret path: the old link stops working once the host applies it. */
	public static function replaceFeedLink(Scope $s, array $record, string $feedId): void {
		$s->transaction(function () use ($s, $record, $feedId) {
			$feed = self::liveFeed($s, $record, $feedId, true);
			$s->execute('UPDATE car_stream_feeds SET path_enc = :p, link_replaced_at = UTC_TIMESTAMP(), updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id AND revoked_at IS NULL', ['p' => Crypto::encrypt(self::newFeedPath()), 'id' => $feed['id']]);
			self::bumpConfig($s, $record['id']);
			$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['feed' => 'link replaced', 'name' => $feed['name']]);
		});
	}

	/** Revoke a feed for good: its path is wiped, so the link can never come back. */
	public static function revokeFeed(Scope $s, array $record, string $feedId, ?string $userId): void {
		$s->transaction(function () use ($s, $record, $feedId, $userId) {
			$feed = self::liveFeed($s, $record, $feedId, true);
			$s->execute('UPDATE car_stream_feeds SET path_enc = NULL, revoked_at = UTC_TIMESTAMP(), revoked_by = :by, updated_at = UTC_TIMESTAMP() WHERE id = :id AND team_id = :team_id AND revoked_at IS NULL', ['by' => $userId, 'id' => $feed['id']]);
			self::bumpConfig($s, $record['id']);
			$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['feed' => 'revoked', 'name' => $feed['name']]);
		});
	}

	/**
	 * A feed's link for an editor to hand out: the host's reported pull_base
	 * and the feed's path. Audited, so the log shows who copied which link.
	 * @throws \InvalidArgumentException when there is no link to give
	 */
	public static function feedLink(Scope $s, array $record, string $feedId): string {
		$feed = self::liveFeed($s, $record, $feedId);
		$age = $record['status_at'] === null ? null : time() - strtotime($record['status_at'] . ' UTC');
		$base = $age !== null && $age <= self::STALE_S ? (self::summary($record['status_json'])['pull_base'] ?? null) : null;
		if ($base === null) {
			throw new \InvalidArgumentException($age === null || $age <= self::STALE_S
				? 'The host has not reported its address yet, so there is no link to copy. Try again once its status shows.'
				: 'The host has not reported for ' . $age . ' s, so its address may have changed. Try again once it reports.');
		}
		$path = Crypto::decrypt($feed['path_enc']);
		if ($path === null) {
			throw new \InvalidArgumentException('This feed\'s link can\'t be read any more (the app key changed). Replace the link.');
		}
		$s->audit(self::AUDIT_TYPE, $record['id'], 'update', ['feed' => 'link copied', 'name' => $feed['name']]);
		return $base . '/' . $path;
	}

	/** Where the HUD sits on look C (its pos), or null for the look's default. */
	public static function hudPos(array $car): ?string {
		$pos = Live::layout($car)['hud']['pos'] ?? null;
		return is_string($pos) ? $pos : null;
	}

	/**
	 * Set the car's overlay look and, on look C, where the HUD sits ('' = the
	 * look's default). Other layout settings stay, those of the other look too,
	 * so switching looks and back loses nothing. Shared with the car's own OBS
	 * overlay page.
	 * @return bool whether anything changed
	 * @throws \InvalidArgumentException when the look or position is unknown
	 */
	public static function setOverlay(Scope $s, array $car, string $look, string $pos): bool {
		if (!isset(Live::LOOKS[$look])) {
			throw new \InvalidArgumentException('Unknown overlay look.');
		}
		if ($pos !== '' && !in_array($pos, Live::POSITIONS, true)) {
			throw new \InvalidArgumentException('Unknown position.');
		}
		$layout = Live::layout($car);
		if ($look === 'c') {
			unset($layout['hud']['pos']);
			if ($pos !== '') {
				$layout['hud']['pos'] = $pos;
			} elseif (($layout['hud'] ?? null) === []) {
				unset($layout['hud']);
			}
		}
		[$json, $err] = Live::cleanLayout($look, $layout ? (string) json_encode($layout) : '');
		if ($err !== null) {
			throw new \InvalidArgumentException($err);
		}
		$oldLook = Live::look($car);
		if ($oldLook === $look && $json === ($car['live_layout'] === null ? null : json_encode(Live::layout($car), JSON_UNESCAPED_SLASHES))) {
			return false;
		}
		$s->transaction(function () use ($s, $car, $look, $json, $oldLook) {
			$s->update('assets', $car['id'], ['live_look' => $look, 'live_layout' => $json], false);
			$record = self::record($s, $car['id']);
			$changes = ['overlay' => array_filter([
				'look' => $oldLook === $look ? null : [$oldLook, $look],
				'layout' => $car['live_layout'] === $json ? null : [$car['live_layout'], $json],
			])];
			if ($record !== null) {
				self::bumpConfig($s, $record['id']);
				$s->audit(self::AUDIT_TYPE, $record['id'], 'update', $changes);
			} else {
				$s->audit('assets', $car['id'], 'update', ['live_look' => [$car['live_look'], $look], 'live_layout' => [$car['live_layout'], $json]]);
			}
		});
		Live::forget($car['id']);
		return true;
	}

	/** The car's overlay changed somewhere else (the car's edit form): the host fetches it again. */
	public static function overlayChanged(Scope $s, string $assetId): void {
		$record = self::record($s, $assetId);
		if ($record !== null) {
			self::bumpConfig($s, $record['id']);
		}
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
		if (($sentinel = Sentinel::describeAudit($c)) !== null) {
			return $sentinel;
		}
		if (isset($c['youtube_key'])) {
			return 'YouTube stream key ' . $c['youtube_key'];
		}
		if (isset($c['feed'])) {
			return 'pull feed "' . ($c['name'] ?? '?') . '" ' . $c['feed'];
		}
		if (isset($c['overlay'])) {
			$parts = [];
			if (isset($c['overlay']['look'])) {
				$parts[] = 'look ' . strtoupper((string) $c['overlay']['look'][0]) . ' → ' . strtoupper((string) $c['overlay']['look'][1]);
			}
			if (isset($c['overlay']['layout'])) {
				$pos = fn (?string $json) => json_decode((string) $json, true)['hud']['pos'] ?? null;
				[$was, $now] = [$pos($c['overlay']['layout'][0]), $pos($c['overlay']['layout'][1])];
				$parts[] = $was !== $now ? 'HUD position ' . ($was ?? 'default') . ' → ' . ($now ?? 'default') : 'layout changed';
			}
			return 'overlay ' . ($parts ? implode(', ', $parts) : 'unchanged');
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
		$cfg = is_array($d['config'] ?? null) ? $d['config'] : [];
		$feeds = [];
		foreach (is_array($d['pull_feeds'] ?? null) && array_is_list($d['pull_feeds']) ? array_slice($d['pull_feeds'], 0, 20) : [] as $f) {
			if (is_array($f) && Uuid::valid($f['id'] ?? null)) {
				$feeds[] = ['id' => $f['id'], 'up' => $bool($f['up'] ?? null), 'readers' => is_int($f['readers'] ?? null) ? $f['readers'] : null];
			}
		}
		$base = $str($d['pull_base'] ?? null, 100);
		return [
			'applied_seq' => is_int($d['applied_seq'] ?? null) ? $d['applied_seq'] : null,
			'mode' => $str($d['mode'] ?? null, 20),
			'mode_set_by' => $str($d['mode_set_by'] ?? null, 80),
			'broadcast' => ['state' => $str($b['state'] ?? null, 10), 'since_utc' => $str($b['since_utc'] ?? null), 'arm_at_utc' => $str($b['arm_at_utc'] ?? null), 'arm_expires_utc' => $str($b['arm_expires_utc'] ?? null)],
			'car_feed' => ['up' => $bool($car['up'] ?? null), 'last_frame_utc' => $str($car['last_frame_utc'] ?? null)],
			'youtube' => ['connected' => $bool($yt['connected'] ?? null), 'fps' => $num($yt['fps'] ?? null), 'kbps' => $num($yt['kbps'] ?? null)],
			'program_feed' => ['enabled' => $bool($pf['enabled'] ?? null), 'readers' => is_int($pf['readers'] ?? null) ? $pf['readers'] : null],
			'config' => ['applied_seq' => is_int($cfg['applied_seq'] ?? null) ? $cfg['applied_seq'] : null, 'error' => $str($cfg['error'] ?? null, 200)],
			'pull_base' => $base !== null && preg_match('#^rtmps?://[A-Za-z0-9.:\[\]-]+\z#', $base) ? $base : null,
			'pull_feeds' => $feeds,
			'overlay' => ['look' => $str(is_array($d['overlay'] ?? null) ? ($d['overlay']['look'] ?? null) : null, 1)],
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
			'config_seq' => (int) $record['config_seq'],
			'youtube_key' => $record['youtube_key_enc'] !== null,
			'feed_max_readers' => self::FEED_MAX_READERS,
			'feeds_unreadable' => self::unreadableFeeds($s, $record['id']),
			'status' => self::summary($record['status_json']),
			'status_age_s' => $at === null ? null : max(0, $now - $at),
			'stale_s' => self::STALE_S,
			'page' => '/garage/' . $record['asset_id'] . '/stream',
			'sentinel' => Sentinel::view($s, $record['asset_id'], $now),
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
