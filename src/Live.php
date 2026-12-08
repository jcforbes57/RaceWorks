<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;
use RaceWorks\Core\Scope;

/**
 * The public side of a car: the token and friendly name in its link, and the
 * JSON the live page and the stream overlay read (docs/live.md).
 *
 * Everything public is built here, from an allow-list: the standing, official
 * laps, class best, the flags, the driver's name, the latest GPS fix, speed and
 * RPM, the track outline and the stream URL. Nothing else from a car's
 * telemetry, fuel or strategy is read, so nothing else can leak.
 */
final class Live {
	public const VERSION = 1;
	/** The JSON is rebuilt at most this often per car, however many viewers poll. */
	public const CACHE_S = 1;
	/** A standing older than this belongs to a session that is over: it is left out. */
	public const STANDING_FRESH_MS = 1_800_000;
	/** A telemetry sample older than this says nothing about now. */
	public const SAMPLE_FRESH_MS = 30_000;
	/** The driver on the run sheet's latest lap is the current driver for this long after that lap was entered. */
	public const DRIVER_FRESH_S = 10_800;

	/**
	 * Whether the flag the page shows means the field is not racing at speed (the predicted lap means nothing under it):
	 * the flag table's decision, official first when fresh, else the FT200's track flag.
	 */
	public static function underCaution(?string $official, ?string $track, bool $code35, bool $officialFresh = true): bool {
		return Flags::isNeutral(Flags::decide($official, $track, $code35, $officialFresh)['kind']);
	}

	/** Where cached JSON lives (tests point it elsewhere). */
	public static ?string $cacheDir = null;

	// ── Links ───────────────────────────────────────────────────────────────

	public static function newToken(): string {
		return bin2hex(random_bytes(16));
	}

	public static function isToken(string $key): bool {
		return (bool) preg_match('/^[a-f0-9]{32}$/', $key);
	}

	/** A slug as typed → its stored form, or null when it can't be one (also for blank). */
	public static function cleanSlug(string $raw): ?string {
		$slug = strtolower(trim($raw));
		return preg_match('/^[a-z0-9][a-z0-9-]{0,39}$/', $slug) && !self::isToken($slug) ? $slug : null;
	}

	/** Make the car's public link (keeps one it has) and, if it has no friendly name, claim its number when nobody else has. */
	public static function enable(Scope $s, string $assetId): void {
		$car = $s->find('assets', $assetId);
		if ($car === null) {
			return;
		}
		$change = [];
		if ($car['live_token'] === null) {
			$change['live_token'] = self::newToken();
		}
		if ($car['live_slug'] === null && ($slug = self::cleanSlug((string) $car['default_number'])) !== null && !self::slugTaken($slug, $assetId)) {
			$change['live_slug'] = $slug;
		}
		if ($change) {
			$s->update('assets', $assetId, $change);
		}
	}

	/** Turn every public page of the car off: the token is cleared, so the link, the overlay and the JSON stop at once. */
	public static function revoke(Scope $s, string $assetId): void {
		$s->update('assets', $assetId, ['live_token' => null]);
		self::forget($assetId);
	}

	/** A new overlay link: the old token stops working. */
	public static function rotate(Scope $s, string $assetId): void {
		$s->update('assets', $assetId, ['live_token' => self::newToken()]);
		self::forget($assetId);
	}

	public static function slugTaken(string $slug, string $exceptAssetId): bool {
		return db()->value('SELECT COUNT(*) FROM assets WHERE live_slug = :s AND id <> :id', ['s' => $slug, 'id' => $exceptAssetId]) > 0;
	}

	/** The car (with its team's name) whose public token or friendly name is $key, while its link is on. */
	public static function resolve(Db $db, string $key, bool $tokenOnly = false): ?array {
		$key = strtolower($key);
		if (self::isToken($key)) {
			$where = 'a.live_token = :k';
		} elseif (!$tokenOnly && self::cleanSlug($key) === $key) {
			$where = 'a.live_slug = :k AND a.live_token IS NOT NULL';
		} else {
			return null;
		}
		return $db->one("SELECT a.*, t.name AS team_name FROM assets a JOIN teams t ON t.id = a.team_id WHERE {$where} LIMIT 1", ['k' => $key]);
	}

	// ── The overlay's look and layout ───────────────────────────────────────

	public const LOOKS = ['b' => 'TV broadcast', 'c' => 'Minimal HUD'];
	public const DEFAULT_LOOK = 'c';
	/** The blocks each look places; the page's CONFIG has their defaults. */
	public const BLOCKS = ['b' => ['clock', 'tower', 'lower', 'map'], 'c' => ['hud', 'flagTab']];
	public const POSITIONS = ['tl', 'tr', 'bl', 'br', 'left-middle', 'right-middle', 'top-center', 'bottom-center'];

	public static function look(array $car): string {
		return isset(self::LOOKS[(string) $car['live_look']]) ? $car['live_look'] : self::DEFAULT_LOOK;
	}

	/**
	 * A layout as typed → the JSON to store (only what differs from the look's
	 * defaults is needed: {"hud": {"pos": "bl", "x": 10, "scale": 0.8}}), or an
	 * error message. Blank is no overrides (null). Blocks of either look are
	 * kept (each page places only its own), so switching looks loses nothing.
	 * Unknown blocks or keys,
	 * unknown positions and out-of-range numbers are errors, not ignored.
	 *
	 * @return array{0: ?string, 1: ?string} [json, error]
	 */
	public static function cleanLayout(string $look, string $raw): array {
		$raw = trim($raw);
		if ($raw === '') {
			return [null, null];
		}
		$in = json_decode($raw, true);
		if (!is_array($in) || ($in !== [] && array_is_list($in))) {
			return [null, 'The layout must be a JSON object such as {"hud": {"pos": "bl"}}.'];
		}
		// Any look's blocks: a layout keeps the other look's placements for when it is switched back.
		$blocks = isset(self::BLOCKS[$look]) ? array_merge(...array_values(self::BLOCKS)) : [];
		$ranges = ['x' => [-1920, 1920], 'y' => [-1080, 1080], 'scale' => [0.3, 2.0], 'margin' => [0, 400]];
		$out = [];
		foreach ($in as $block => $cfg) {
			if (!in_array($block, $blocks, true) || !is_array($cfg) || ($cfg !== [] && array_is_list($cfg))) {
				return [null, 'Blocks: ' . implode(', ', self::BLOCKS['c']) . ' (look C); ' . implode(', ', self::BLOCKS['b']) . ' (look B). Each is an object like {"pos": "bl", "x": 0, "y": 0, "scale": 1}.'];
			}
			foreach ($cfg as $k => $v) {
				if ($k === 'pos') {
					if (!in_array($v, self::POSITIONS, true)) {
						return [null, "pos must be one of: " . implode(', ', self::POSITIONS) . '.'];
					}
				} elseif (isset($ranges[$k])) {
					if ((!is_int($v) && !is_float($v)) || $v < $ranges[$k][0] || $v > $ranges[$k][1]) {
						return [null, "{$block}.{$k} must be a number from {$ranges[$k][0]} to {$ranges[$k][1]}."];
					}
				} else {
					return [null, "{$block}.{$k} isn't a setting (use pos, x, y, scale, margin)."];
				}
				$out[$block][$k] = $v;
			}
		}
		return [$out ? json_encode($out, JSON_UNESCAPED_SLASHES) : null, null];
	}

	/** The car's layout overrides, empty when none or unreadable. */
	public static function layout(array $car): array {
		$l = json_decode((string) $car['live_layout'], true);
		return is_array($l) ? $l : [];
	}

	// ── The JSON, cached ────────────────────────────────────────────────────

	/** The response body for a car, rebuilt when the cached copy is over CACHE_S old. */
	public static function json(array $car, ?int $nowMs = null): string {
		$nowMs ??= (int) floor(microtime(true) * 1000);
		$file = self::cacheFile($car['id']);
		// The file is "<built at, ms>\n<body>".
		$cached = @file_get_contents($file);
		if ($cached !== false && ($nl = strpos($cached, "\n")) !== false) {
			$age = $nowMs - (int) substr($cached, 0, $nl);
			if ($age >= 0 && $age < self::CACHE_S * 1000) {
				return substr($cached, $nl + 1);
			}
		}
		$body = (string) json_encode(self::payload(new Scope(db(), $car['team_id'], null), $car, $nowMs), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
		$dir = dirname($file);
		if (is_dir($dir) || @mkdir($dir, 0775, true)) {
			$tmp = $file . '.' . getmypid() . '.tmp';
			if (@file_put_contents($tmp, $nowMs . "\n" . $body) !== false) {
				@rename($tmp, $file);
			}
		}
		return $body;
	}

	public static function forget(string $assetId): void {
		@unlink(self::cacheFile($assetId));
	}

	private static function cacheFile(string $assetId): string {
		return (self::$cacheDir ?? RW_ROOT . '/storage/cache') . '/live-' . preg_replace('/[^a-f0-9-]/', '', $assetId) . '.json';
	}

	// ── The payload ─────────────────────────────────────────────────────────

	/** The overlay JSON (contract v1). Absent values are null. */
	public static function payload(Scope $s, array $car, int $nowMs): array {
		$entry = $s->one(
			'SELECT en.race_number, e.id AS event_id, e.track_id FROM event_entries en JOIN events e ON e.id = en.event_id AND e.team_id = en.team_id
			 WHERE en.team_id = :team_id AND en.asset_id = :a
			   AND e.start_date <= DATE_ADD(:d, INTERVAL 1 DAY) AND e.end_date >= DATE_SUB(:d, INTERVAL 1 DAY)
			 ORDER BY e.start_date DESC, e.id LIMIT 1',
			['a' => $car['id'], 'd' => gmdate('Y-m-d', intdiv($nowMs, 1000))],
		);
		$number = trim((string) ($entry['race_number'] ?? '')) ?: trim((string) $car['default_number']);

		$st = $s->one(
			'SELECT * FROM timing_standings WHERE team_id = :team_id AND asset_id = :a AND at_ms >= :since ORDER BY at_ms DESC LIMIT 1',
			['a' => $car['id'], 'since' => $nowMs - self::STANDING_FRESH_MS],
		);
		// One session may be known by two keys (Timing aliases): the standings, laps, flags and class bests may each come under either.
		$session = $st['session_key'] ?? null;

		$lap = ['number' => $st['laps'] ?? null, 'last_ms' => null, 'best_ms' => null, 'class_best_ms' => null, 'class_best_car' => null];
		$official = null;
		$officialFresh = false;
		$officialHolds = false;
		if ($session !== null) {
			$keys = [];
			foreach ((new Timing($s))->sessionKeys((string) $car['id'], $session) as $i => $k) {
				$keys['k' . $i] = $k;
			}
			$in = 'session_key IN (:' . implode(', :', array_keys($keys)) . ')';
			$lap['last_ms'] = self::int($s->value('SELECT lap_ms FROM timing_laps WHERE team_id = :team_id AND asset_id = :a AND ' . $in . ' ORDER BY lap_no DESC LIMIT 1', ['a' => $car['id']] + $keys));
			$lap['best_ms'] = self::int($s->value('SELECT MIN(lap_ms) FROM timing_laps WHERE team_id = :team_id AND asset_id = :a AND ' . $in, ['a' => $car['id']] + $keys));
			$cb = $s->one('SELECT best_ms, best_car FROM timing_class_bests WHERE team_id = :team_id AND ' . $in . ' AND class_name = :c ORDER BY best_ms LIMIT 1', ['c' => (string) $st['class_name']] + $keys);
			$lap['class_best_ms'] = self::int($cb['best_ms'] ?? null);
			$lap['class_best_car'] = $cb['best_car'] ?? null;
			$flagRow = $s->one('SELECT flag, started_at FROM timing_flags WHERE team_id = :team_id AND ' . $in . ' AND started_at <= :now ORDER BY started_at DESC LIMIT 1', ['now' => Telemetry::dt($nowMs)] + $keys);
			// A meatball that does not name this car says nothing here (and ends the flag before it, as any flag we ignore does).
			$official = Flags::forCar($flagRow['flag'] ?? null, $number);
			if ($flagRow !== null) {
				$lastLap = $s->value('SELECT MAX(crossed_at) FROM timing_laps WHERE team_id = :team_id AND ' . $in, $keys);
				$officialFresh = $nowMs <= LapFlags::seenUntil(Telemetry::dtToMs((string) $flagRow['started_at']), $lastLap === null ? null : Telemetry::dtToMs((string) $lastLap));
				$officialHolds = Flags::prop(Flags::kind($official), 'holds') === true;
			}
		}

		$tel = self::telemetry($s, $car['id'], $nowMs);
		// A red, a caution or the finish is not re-sent while the field is stopped, so it stands until the next flag, unless
		// the FT200 says the track is green (the bridge may have died under it).
		$officialFresh = $officialFresh || ($officialHolds && Flags::kind($tel['flags']['track']) !== 'green');
		// RaceCapture's prediction means nothing under a caution.
		$lap += self::underCaution($official, $tel['flags']['track'], $tel['flags']['code35'], $officialFresh)
			? ['predicted_ms' => null, 'delta_ms' => null, 'pred_utc' => null] : $tel['pred'];
		// The previous lap: official timing's, else the logger's latest whole lap of the last half hour.
		$lap['last_ms'] ??= self::int($s->value(
			'SELECT tl.lap_ms FROM telemetry_laps tl JOIN telemetry_sessions ts ON ts.id = tl.session_id
			 WHERE tl.team_id = :team_id AND ts.asset_id = :a AND tl.partial = 0 AND tl.lap_ms IS NOT NULL AND tl.end_at <= :now AND tl.end_at >= :since
			 ORDER BY tl.end_at DESC LIMIT 1',
			['a' => $car['id'], 'now' => Telemetry::dt($nowMs), 'since' => Telemetry::dt($nowMs - 1_800_000)],
		));
		$track = $entry['track_id'] ?? null;
		$trackName = $track === null ? null : $s->one('SELECT name, short_name FROM tracks WHERE team_id = :team_id AND id = :t', ['t' => $track]);

		return [
			'v' => self::VERSION,
			'updated_utc' => $nowMs,
			'car' => ['number' => $number === '' ? null : $number, 'name' => $car['team_name'], 'class' => $st['class_name'] ?? null],
			'driver' => self::driver($s, $car['id'], $nowMs),
			'session' => [
				'name' => $st['session_name'] ?? null,
				'kind' => self::sessionKind($st['session_name'] ?? null),
				'time_left_s' => self::int($st['time_left_s'] ?? null),
				'laps_to_go' => self::int($st['laps_to_go'] ?? null),
			],
			'flag' => ['official' => $official, 'official_kind' => Flags::kind($official), 'official_fresh' => $officialFresh] + $tel['flags'],
			'position' => [
				'overall' => self::int($st['position_overall'] ?? null), 'overall_of' => self::int($st['cars_overall'] ?? null),
				'class' => self::int($st['position_class'] ?? null), 'class_of' => self::int($st['cars_class'] ?? null),
			],
			'lap' => $lap,
			'gap' => [
				'ahead' => $st !== null && $st['ahead_car'] !== null ? ['car' => $st['ahead_car'], 'ms' => self::int($st['ahead_ms'])] : null,
				'behind' => $st !== null && $st['behind_car'] !== null ? ['car' => $st['behind_car'], 'ms' => self::int($st['behind_ms'])] : null,
			],
			'map' => [
				'track' => $trackName === null ? null : trim(strtolower(preg_replace('/[^A-Za-z0-9]+/', '-', (string) ($trackName['short_name'] ?: $trackName['name']))), '-'),
				'outline' => $track === null ? null : TrackOutline::forTrack($s, $track, $nowMs),
				'car' => $tel['fix'],
			],
			'telemetry' => $tel['values'],
			'video' => ['youtube_url' => $car['live_youtube_url'] ?: null, 'embed_url' => self::embedUrl($car['live_youtube_url'])],
		];
	}

	/** A session's name as a kind: race, qualifying, practice, or null when the name says none. */
	public static function sessionKind(?string $name): ?string {
		if ($name === null) {
			return null;
		}
		return match (true) {
			(bool) preg_match('/qual/i', $name) => 'qualifying',
			(bool) preg_match('/practice|warm|test|shakedown/i', $name) => 'practice',
			(bool) preg_match('/race|hour|sprint|enduro|feature/i', $name) => 'race',
			default => null,
		};
	}

	/** The name of whoever drove the car's latest lap on a run sheet, while that lap is recent. */
	private static function driver(Scope $s, string $assetId, int $nowMs): ?string {
		$p = $s->one(
			'SELECT pe.first_name, pe.last_name FROM strategy_laps sl
			 JOIN strategy_plans sp ON sp.id = sl.plan_id AND sp.team_id = sl.team_id
			 JOIN event_entries en ON en.id = sp.entry_id AND en.team_id = sp.team_id
			 JOIN people pe ON pe.id = sl.driver_person_id AND pe.team_id = sl.team_id
			 WHERE sl.team_id = :team_id AND en.asset_id = :a AND sl.deleted_at IS NULL AND sl.created_at >= :since
			 ORDER BY sl.created_at DESC, sl.seq DESC LIMIT 1',
			['a' => $assetId, 'since' => gmdate('Y-m-d H:i:s', intdiv($nowMs, 1000) - self::DRIVER_FRESH_S)],
		);
		return $p === null ? null : trim($p['first_name'] . ' ' . $p['last_name']);
	}

	/**
	 * The car's latest telemetry: the FT200's flags, the GPS fix, speed in mph and
	 * RPM. Only these channels are read out of the sample.
	 *
	 * @return array{flags: array, fix: ?array, values: ?array, pred: array}
	 */
	private static function telemetry(Scope $s, string $assetId, int $nowMs): array {
		$out = ['flags' => ['local' => null, 'code35' => false, 'track' => null], 'fix' => null, 'values' => null, 'pred' => ['predicted_ms' => null, 'delta_ms' => null, 'pred_utc' => null]];
		$session = $s->one('SELECT id, channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :a ORDER BY last_seen_at DESC LIMIT 1', ['a' => $assetId]);
		if ($session === null) {
			return $out;
		}
		$seen = [];
		foreach ($s->all('SELECT scope, level FROM telemetry_flags WHERE team_id = :team_id AND session_id = :s AND scope IN (\'track\', \'local\') ORDER BY started_at DESC LIMIT 10', ['s' => $session['id']]) as $f) {
			$seen[$f['scope']] ??= $f['level'];
		}
		$track = $seen['track'] ?? null;
		$out['flags']['code35'] = Flags::kind($track) === 'code35';
		$out['flags']['track'] = Flags::kind($track) !== null ? ucfirst($track) : null;
		// The flag station's flag is for the contract's readers; the page decides from the track flag.
		$local = $seen['local'] ?? null;
		$out['flags']['local'] = Flags::kind($local) !== null || in_array($local, Telemetry::LOCAL_EXTRA_LEVELS, true) ? ucfirst($local) : null;

		$sample = $s->one('SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s ORDER BY at DESC LIMIT 1', ['s' => $session['id']]);
		$atMs = $sample === null ? null : self::dtMs((string) $sample['at']);
		if ($atMs === null || $nowMs - $atMs > self::SAMPLE_FRESH_MS) {
			return $out;
		}
		$ch = self::channels(json_decode((string) $session['channels_json'], true) ?: []);
		$d = json_decode((string) $sample['data_json'], true) ?: [];
		$fix = self::fix($d[$ch['lat']] ?? null, $d[$ch['lon']] ?? null);
		if ($fix !== null) {
			$out['fix'] = ['lat' => $fix[0], 'lon' => $fix[1], 'utc' => $atMs];
		}
		$speed = $ch['speed'] !== null && is_numeric($d[$ch['speed']] ?? null) ? round((float) $d[$ch['speed']] * $ch['speed_to_mph'], 1) : null;
		$rpm = $ch['rpm'] !== null && is_numeric($d[$ch['rpm']] ?? null) ? (int) round((float) $d[$ch['rpm']]) : null;
		$out['values'] = ['speed_mph' => $speed, 'rpm' => $rpm, 'utc' => $atMs];
		// RaceCapture's predicted lap (PredTime, minutes) and delta to its best lap (LapDelta, seconds); 0 or empty means none.
		$pred = $ch['pred'] !== null && is_numeric($d[$ch['pred']] ?? null) && (float) $d[$ch['pred']] > 0 ? (int) round((float) $d[$ch['pred']] * 60000) : null;
		$delta = $ch['delta'] !== null && is_numeric($d[$ch['delta']] ?? null) && (float) $d[$ch['delta']] != 0.0 ? (int) round((float) $d[$ch['delta']] * 1000) : null;
		$out['pred'] = ['predicted_ms' => $pred, 'delta_ms' => $pred === null ? null : $delta, 'pred_utc' => $pred === null ? null : $atMs];
		return $out;
	}

	/**
	 * Which of a session's channels are latitude, longitude, speed and RPM, and
	 * the factor taking the speed channel's unit to mph. Names are the
	 * logger's (the 979 has Latitude, Longitude, Speed); others are matched by
	 * the usual spellings.
	 *
	 * @param list<array{name?: string, units?: string}> $channels
	 * @return array{lat: ?string, lon: ?string, speed: ?string, speed_to_mph: float, rpm: ?string, pred: ?string, delta: ?string}
	 */
	public static function channels(array $channels): array {
		$names = [];
		$units = [];
		foreach ($channels as $c) {
			if (is_array($c) && is_string($c['name'] ?? null)) {
				$names[] = $c['name'];
				$units[$c['name']] = strtolower(trim((string) ($c['units'] ?? '')));
			}
		}
		$pick = function (array $patterns) use ($names): ?string {
			foreach ($patterns as $p) {
				foreach ($names as $n) {
					if (preg_match($p, $n)) {
						return $n;
					}
				}
			}
			return null;
		};
		$speed = $pick(['/^speed$/i', '/^gps[_ ]?speed$/i', '/^(vehicle[_ ]?)?speed(_?(mph|kph))?$/i']);
		$unit = $speed === null ? '' : $units[$speed];
		return [
			'lat' => $pick(['/^lat(itude)?$/i', '/^gps[_ ]?lat(itude)?$/i']),
			'lon' => $pick(['/^lon(gitude)?$/i', '/^lng$/i', '/^gps[_ ]?lon(gitude)?$/i']),
			'speed' => $speed,
			'speed_to_mph' => match (true) {
				in_array($unit, ['km/h', 'kph', 'kmh', 'km/hr'], true) => 0.621371,
				in_array($unit, ['m/s', 'mps'], true) => 2.236936,
				in_array($unit, ['kt', 'kts', 'knots'], true) => 1.150779,
				default => 1.0,
			},
			'rpm' => $pick(['/^rpm$/i', '/^(ecu|engine)[_ ]?rpm$/i', '/^rpm[_ ]/i']),
			'pred' => $pick(['/^pred(icted)?[_ ]?(lap)?[_ ]?time$/i']),
			'delta' => $pick(['/^lap[_ ]?delta$/i']),
		];
	}

	/** A GPS fix as [lat, lon], or null for a missing, impossible or 0,0 position. */
	public static function fix(mixed $lat, mixed $lon): ?array {
		if (!is_numeric($lat) || !is_numeric($lon)) {
			return null;
		}
		$lat = (float) $lat;
		$lon = (float) $lon;
		if (abs($lat) > 90 || abs($lon) > 180 || (abs($lat) < 0.0001 && abs($lon) < 0.0001)) {
			return null;
		}
		return [round($lat, 6), round($lon, 6)];
	}

	/** 'Y-m-d H:i:s.v' (UTC) → ms since 1970. */
	public static function dtMs(string $dt): int {
		[$sec, $frac] = array_pad(explode('.', $dt, 2), 2, '0');
		return strtotime($sec . ' UTC') * 1000 + (int) str_pad(substr($frac, 0, 3), 3, '0');
	}

	private static function int(mixed $v): ?int {
		return $v === null || $v === false ? null : (int) $v;
	}

	// ── The stream ──────────────────────────────────────────────────────────

	/**
	 * A YouTube link as the address its player embeds, or null for anything else.
	 * Watch, live, youtu.be and embed links give the video; a /channel/UC… link
	 * gives the channel's current live stream, which keeps working from one
	 * stream to the next.
	 */
	public static function embedUrl(?string $url): ?string {
		$u = parse_url(trim((string) $url));
		if (!$u || !in_array(strtolower($u['scheme'] ?? ''), ['http', 'https'], true)) {
			return null;
		}
		$host = strtolower(preg_replace('/^(www|m)\./i', '', (string) ($u['host'] ?? '')));
		$path = (string) ($u['path'] ?? '');
		$video = null;
		if ($host === 'youtu.be' && preg_match('#^/([A-Za-z0-9_-]{11})#', $path, $m)) {
			$video = $m[1];
		} elseif (in_array($host, ['youtube.com', 'youtube-nocookie.com'], true)) {
			parse_str((string) ($u['query'] ?? ''), $q);
			if (is_string($q['v'] ?? null) && preg_match('/^[A-Za-z0-9_-]{11}$/', $q['v'])) {
				$video = $q['v'];
			} elseif (preg_match('#^/(?:live|embed|v|shorts)/([A-Za-z0-9_-]{11})#', $path, $m)) {
				$video = $m[1];
			} elseif (preg_match('#^/channel/(UC[A-Za-z0-9_-]{22})#', $path, $m)) {
				return 'https://www.youtube.com/embed/live_stream?channel=' . $m[1] . '&autoplay=1&mute=1';
			}
		}
		return $video === null ? null : 'https://www.youtube.com/embed/' . $video . '?autoplay=1&mute=1';
	}
}
