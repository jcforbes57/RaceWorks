<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Telemetry\Convert;

/**
 * What the run sheet's track map needs from the server (public/js/track-map.js):
 * the track's outline and our car's latest GPS fix. Every other car is placed
 * in the browser from Race Monitor's crossings.
 *
 * The outline is a bundled one (src/tracks/*.json, drawn from one clean GPS
 * lap with no gaps, starting on the start/finish line) when the event's track
 * matches one by name, else the one kept from the team's own telemetry
 * (TrackOutline), else a bundled one whose line is within BUNDLED_NEAR_M of
 * our car. Both kinds start where a telemetry lap starts: the line.
 */
final class TrackMap {
	/** An event's layout in SQL (events aliased e): the one it names, else its track's default. */
	public const EVENT_LAYOUT_SQL = '(CASE WHEN e.layout_id IS NOT NULL THEN e.layout_id ELSE (SELECT d.id FROM track_layouts d WHERE d.track_id = e.track_id AND d.is_default = 1 ORDER BY d.id LIMIT 1) END)';
	/** A bundled outline is this close to our car's fix to be the track it's on. */
	public const BUNDLED_NEAR_M = 3000;
	private const MPS_PER_MPH = 0.44704;
	/** How many of the newest samples are searched for a GPS fix. */
	private const FIX_TRIES = 5;
	/** How far back (ms) and how many fixes fixHistory returns: enough laps for the lap clock's usual and best. */
	public const HISTORY_MS = 3 * 3600 * 1000;
	public const HISTORY_MAX = 12000;

	/** Where the bundled outlines are (tests point it elsewhere). */
	public static ?string $bundledDir = null;

	/**
	 * @return array{track: ?string, outline: ?list<array{0: float, 1: float}>, outline_source: ?string, sectors: ?array, corners: list<array>,
	 *   car: ?array{lat: float, lon: float, utc: int, speed_mps: ?float}, now_ms: int, empty: ?string}
	 */
	public static function forPlan(Scope $s, array $plan, int $nowMs): array {
		$event = $s->one('SELECT track_id FROM events WHERE team_id = :team_id AND id = :id', ['id' => $plan['event_id']]);
		$track = !empty($event['track_id']) ? $s->one('SELECT id, name, short_name FROM tracks t WHERE ' . Tracks::visible() . ' AND t.id = :t', ['t' => $event['track_id']]) : null;
		$assetId = $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		$car = $assetId ? self::latestFix($s, (string) $assetId, $nowMs) : null;

		[$outline, $source] = self::outlineFor($s, $track, $car, $nowMs);

		return [
			'track' => $track['name'] ?? null,
			'outline' => $outline,
			'outline_source' => $source,
			// The track's sector boundaries along that outline (null: none placed), for the lap timeline.
			'sectors' => $track ? TrackSectors::boundariesFor($s, $track['id'], $outline) : null,
			// Corners to tick on the lap timeline: the stored ones, else those predicted from the outline.
			'corners' => $track ? TrackSectors::cornersFor($s, $track['id'], $outline) : [],
			'car' => $car,
			'now_ms' => $nowMs,
			'empty' => $outline !== null ? null : ($track === null
				? 'Set the event\'s track to draw the map.'
				: 'No outline for ' . $track['name'] . ' yet: it is drawn from one clean lap of our car\'s GPS once the logger has sent one.'),
		];
	}

	/**
	 * The outline for a track and where it came from ('bundled' or 'telemetry'), or [null, null].
	 * $car (a fix) lets a bundled outline be found by the car being on it when the track has no
	 * outline of its own.
	 *
	 * @param ?array{id: string, name: string, short_name: ?string} $track
	 * @return array{0: ?list<array{0: float, 1: float}>, 1: ?string}
	 */
	public static function outlineFor(Scope $s, ?array $track, ?array $car, int $nowMs): array {
		$bundled = $track ? self::bundledByName([(string) $track['short_name'], (string) $track['name']]) : null;
		if ($bundled !== null) {
			return [$bundled, 'bundled'];
		}
		if ($track && ($kept = TrackOutline::forTrack($s, $track['id'], $nowMs)) !== null) {
			return [$kept, 'telemetry'];
		}
		if ($car !== null && ($near = self::bundledNear($car['lat'], $car['lon'])) !== null) {
			return [$near, 'bundled'];
		}
		return [null, null];
	}

	/** Every bundled track: [match words, outline]. @return list<array{match: list<string>, outline: list<array>}> */
	private static function bundled(): array {
		$out = [];
		foreach (glob((self::$bundledDir ?? __DIR__ . '/tracks') . '/*.json') ?: [] as $file) {
			$t = json_decode((string) file_get_contents($file), true);
			if (is_array($t) && is_array($t['outline'] ?? null) && count($t['outline']) >= TrackOutline::MIN_POINTS) {
				$out[] = ['match' => array_map('strval', (array) ($t['match'] ?? [])), 'outline' => $t['outline']];
			}
		}
		return $out;
	}

	/** A track's name as the bundled files' match words: lowercase, words joined by '-'. */
	public static function slug(string $name): string {
		return trim(strtolower((string) preg_replace('/[^A-Za-z0-9]+/', '-', $name)), '-');
	}

	/** @param list<string> $names */
	public static function bundledByName(array $names): ?array {
		$slugs = array_filter(array_map([self::class, 'slug'], $names));
		foreach (self::bundled() as $t) {
			if (array_intersect($slugs, $t['match'])) {
				return $t['outline'];
			}
		}
		return null;
	}

	public static function bundledNear(float $lat, float $lon): ?array {
		foreach (self::bundled() as $t) {
			[$la, $lo] = $t['outline'][0];
			$m = hypot(($lat - $la) * 111320, ($lon - $lo) * 111320 * cos(deg2rad($la)));
			if ($m <= self::BUNDLED_NEAR_M) {
				return $t['outline'];
			}
		}
		return null;
	}

	/**
	 * Our car's stored GPS fixes, oldest first, as [utc ms, lat, lon]: what the lap clock replays after a reload to
	 * rebuild its usual and best sector times. The newest HISTORY_MAX within HISTORY_MS of now; [] without a car or channels.
	 *
	 * @return list<array{0: int, 1: float, 2: float}>
	 */
	public static function fixHistory(Scope $s, array $plan, int $nowMs): array {
		$assetId = $plan['entry_id'] ? $s->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		if (!$assetId) {
			return [];
		}
		$session = $s->one('SELECT id, channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :a ORDER BY last_seen_at DESC LIMIT 1', ['a' => $assetId]);
		if ($session === null) {
			return [];
		}
		$ch = Live::channels(json_decode((string) $session['channels_json'], true) ?: []);
		if ($ch['lat'] === null || $ch['lon'] === null) {
			return [];
		}
		$rows = $s->all(
			'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at >= :since ORDER BY at DESC LIMIT ' . self::HISTORY_MAX,
			['s' => $session['id'], 'since' => Convert::dt($nowMs - self::HISTORY_MS)],
		);
		$out = [];
		foreach (array_reverse($rows) as $r) {
			$d = json_decode((string) $r['data_json'], true) ?: [];
			$fix = Live::fix($d[$ch['lat']] ?? null, $d[$ch['lon']] ?? null);
			if ($fix !== null) {
				$out[] = [Time::dbMs((string) $r['at']), $fix[0], $fix[1]];
			}
		}
		return $out;
	}

	/** Our car's newest GPS fix and its speed in m/s (null without a speed channel), while it is fresh (Live::SAMPLE_FRESH_MS). */
	private static function latestFix(Scope $s, string $assetId, int $nowMs): ?array {
		$session = $s->one('SELECT id, channels_json FROM telemetry_sessions WHERE team_id = :team_id AND asset_id = :a ORDER BY last_seen_at DESC LIMIT 1', ['a' => $assetId]);
		if ($session === null) {
			return null;
		}
		$ch = Live::channels(json_decode((string) $session['channels_json'], true) ?: []);
		if ($ch['lat'] === null || $ch['lon'] === null) {
			return null;
		}
		$rows = $s->all(
			'SELECT at, data_json FROM telemetry_samples WHERE team_id = :team_id AND session_id = :s AND at >= :since ORDER BY at DESC LIMIT ' . self::FIX_TRIES,
			['s' => $session['id'], 'since' => Convert::dt($nowMs - Live::SAMPLE_FRESH_MS)],
		);
		// The logger leaves PredTime out of about every other sample: the prediction is the newest one among these rows.
		$pred = null;
		foreach ($rows as $r) {
			$d = json_decode((string) $r['data_json'], true) ?: [];
			$p = $ch['pred'] !== null && is_numeric($d[$ch['pred']] ?? null) && (float) $d[$ch['pred']] > 0 ? (float) $d[$ch['pred']] : null;
			if ($p !== null) {
				$delta = $ch['delta'] !== null && is_numeric($d[$ch['delta']] ?? null) && (float) $d[$ch['delta']] != 0.0 ? (int) round((float) $d[$ch['delta']] * 1000) : null;
				$pred = ['predicted_ms' => (int) round($p * 60000), 'delta_ms' => $delta, 'predicted_utc' => Time::dbMs((string) $r['at'])];
				break;
			}
		}
		foreach ($rows as $r) {
			$d = json_decode((string) $r['data_json'], true) ?: [];
			$fix = Live::fix($d[$ch['lat']] ?? null, $d[$ch['lon']] ?? null);
			if ($fix !== null) {
				$speed = $ch['speed'] !== null && is_numeric($d[$ch['speed']] ?? null) ? round((float) $d[$ch['speed']] * $ch['speed_to_mph'] * self::MPS_PER_MPH, 1) : null;
				return ['lat' => $fix[0], 'lon' => $fix[1], 'utc' => Time::dbMs((string) $r['at']), 'speed_mps' => $speed]
					+ ($pred ?? ['predicted_ms' => null, 'delta_ms' => null, 'predicted_utc' => null]);
			}
		}
		return null;
	}
}
