<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Our car's pit stops as Red Mist's timing reports them (Exports/GetPitStops, anonymous):
 * the lap, and the pit lane's duration and, when Red Mist has them, the times in and out.
 * Fetched through Http::cached and kept in feed_cache; a finished session's report is
 * kept for good, a live one is read again after LIVE_SECONDS.
 */
final class RedMistPitStops {
	public const LIVE_SECONDS = 30;
	private const FOREVER = 315360000;

	public static function url(int $event, int $session): string {
		return 'https://api.redmist.racing/status/Exports/GetPitStops?eventId=' . $event . '&sessionId=' . $session . '&format=json';
	}

	/** [event, session] from a timing session key like "redmist:540:35"; null for any other key. */
	public static function idsOf(string $key): ?array {
		return preg_match('/^redmist:(\d+):(\d+)$/', $key, $m) ? [(int) $m[1], (int) $m[2]] : null;
	}

	/** The session's report as ['report' => array, 'fetched_at' => int], or null when Red Mist has none. */
	public static function report(int $event, int $session): ?array {
		$key = 'rm-pits:' . $event . ':' . $session;
		$row = db()->one('SELECT body FROM feed_cache WHERE cache_key = :k', ['k' => $key]);
		$kept = $row ? json_decode((string) $row['body'], true) : null;
		$final = is_array($kept) && ($kept['sessionStillLive'] ?? true) === false;
		$r = Http::cached($key, self::url($event, $session), $final ? self::FOREVER : self::LIVE_SECONDS);
		$none = $r['body'] !== null && (json_decode($r['body'], true)['noReport'] ?? false) === true;
		if ($r['body'] === null || ($none && $r['stale'])) {
			// No report (a series without pit data answers 404) and none kept: remembered, so polling doesn't ask Red Mist each time.
			// For good only when the session is over and Red Mist's availability says it has no pit report; any other miss
			// (a timeout, an error, a report that exists but didn't arrive) is asked again after LIVE_SECONDS.
			$avail = Http::get('https://api.redmist.racing/status/Exports/GetAvailability?eventId=' . $event . '&sessionId=' . $session);
			$a = $avail === null ? null : json_decode($avail, true);
			$over = is_array($a) && ($a['sessionCompleted'] ?? false) === true && ($a['pitReportAvailable'] ?? true) === false;
			db()->run(
				'INSERT INTO feed_cache (cache_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
				 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
				['k' => $key, 'b' => json_encode(['noReport' => true, 'sessionStillLive' => !$over])],
			);
			return null;
		}
		$report = $r['body'] === null ? null : json_decode($r['body'], true);
		return is_array($report) && isset($report['pitStops']) && is_array($report['pitStops']) ? ['report' => $report, 'fetched_at' => (int) $r['fetched_at']] : null;
	}

	/**
	 * One car's stops, in lap order: [{lap, endLap, inMs, outMs, durationMs}]. lap and endLap are the
	 * laps the stop spans (an in-lap and an out-lap are two when Red Mist saw both); inMs and outMs are
	 * UTC ms, null where Red Mist has no entry time; durationMs is the pit lane time, null when unknown.
	 */
	public static function stopsOf(array $report, string $car): array {
		$out = [];
		foreach ($report['pitStops'] as $p) {
			if ((string) ($p['carNumber'] ?? '') !== $car || !isset($p['startLap'])) {
				continue;
			}
			$out[] = [
				'lap' => (int) $p['startLap'],
				'endLap' => (int) ($p['endLap'] ?? $p['startLap']),
				'inMs' => self::ms($p['pitEntryTime'] ?? null),
				'outMs' => self::ms($p['pitExitTime'] ?? null),
				'durationMs' => isset($p['pitDurationMs']) ? (int) $p['pitDurationMs'] : null,
			];
		}
		usort($out, fn ($a, $b) => $a['lap'] <=> $b['lap']);
		return $out;
	}

	private static function ms(mixed $iso): ?int {
		if (!is_string($iso) || $iso === '') {
			return null;
		}
		try {
			return (int) (new \DateTimeImmutable($iso))->format('Uv');
		} catch (\Exception) {
			return null;
		}
	}
}
