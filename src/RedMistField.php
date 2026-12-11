<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Every car's laps in a Red Mist session (Events/LoadSessionLaps, anonymous), for the race report.
 *
 * Red Mist stores one row per car per lap: about 9,700 rows and 7 MB of JSON for a 7-hour race. Only what the
 * report needs is kept, in the shape of tests/fixtures/field-cota-race*.json:
 *   ['cars' => [['n' => '979', 'cls' => 'GTO', 'drivers' => ['Ann', 'Bo'], 'laps' => [[lap, totalMs, lapMs, pit, flag, driver], ...]]]]
 * pit is 1 when the lap included a pit stop (Red Mist marks the in-lap and the out-lap), flag is Red Mist's code
 * (1 green, 2 yellow, 3 red, 12 waving yellow...), driver indexes drivers from 1 (0: not known).
 *
 * The compact copy is kept in feed_cache: for good once Red Mist says the session is over, else a minute.
 */
final class RedMistField {
	public const LIVE_SECONDS = 60;
	private const TIMEOUT = 60;

	public static function url(int $event, int $session): string {
		return RedMistApi::base() . '/Events/LoadSessionLaps?eventId=' . $event . '&sessionId=' . $session;
	}

	/** The session's field as ['cars' => [...], 'final' => bool, 'fetched_at' => int], or null when Red Mist has none. */
	public static function field(int $event, int $session): ?array {
		$key = 'rm-field:' . $event . ':' . $session;
		$row = db()->one('SELECT fetched_at, body FROM feed_cache WHERE cache_key = :k', ['k' => $key]);
		$kept = $row ? json_decode((string) $row['body'], true) : null;
		$at = $row ? (int) strtotime($row['fetched_at'] . ' UTC') : 0;
		if (is_array($kept) && (($kept['final'] ?? false) || $at > time() - self::LIVE_SECONDS)) {
			return $kept + ['fetched_at' => $at];
		}
		$body = Http::get(self::url($event, $session), self::TIMEOUT);
		$rows = $body === null ? null : json_decode($body, true);
		if (!is_array($rows) || !$rows) {
			return is_array($kept) ? $kept + ['fetched_at' => $at] : null;   // Red Mist unreachable: the last copy, however old
		}
		$avail = Http::get(RedMistApi::base() . '/Exports/GetAvailability?eventId=' . $event . '&sessionId=' . $session);
		$a = $avail === null ? null : json_decode($avail, true);
		$field = ['cars' => self::compact($rows), 'final' => is_array($a) && ($a['sessionCompleted'] ?? false) === true];
		db()->run(
			'INSERT INTO feed_cache (cache_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
			 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
			['k' => $key, 'b' => json_encode($field, JSON_UNESCAPED_UNICODE)],
		);
		return $field + ['fetched_at' => time()];
	}

	/**
	 * Red Mist's stored lap rows (any order) as the compact field. A lap seen twice keeps its last row; lap 0 (the
	 * grid) and rows without a race time are dropped.
	 *
	 * @param list<array> $rows
	 */
	public static function compact(array $rows): array {
		$cars = [];
		foreach ($rows as $r) {
			if (!is_array($r) || !isset($r['n']) || (string) $r['n'] === '') {
				continue;
			}
			$lap = (int) ($r['llp'] ?? 0);
			$total = self::ms($r['ttm'] ?? null);
			if ($lap < 1 || $total === null) {
				continue;
			}
			$n = (string) $r['n'];
			$cars[$n] ??= ['n' => $n, 'cls' => '', 'drivers' => [], 'laps' => []];
			$c = &$cars[$n];
			if (($r['class'] ?? '') !== '') {
				$c['cls'] = (string) $r['class'];
			}
			$name = trim((string) ($r['dn'] ?? ''));
			$driver = 0;
			if ($name !== '') {
				$i = array_search($name, $c['drivers'], true);
				if ($i === false) {
					$c['drivers'][] = mb_substr($name, 0, 60);
					$i = count($c['drivers']) - 1;
				}
				$driver = $i + 1;
			}
			$c['laps'][$lap] = [$lap, $total, self::ms($r['ltm'] ?? null) ?? 0, !empty($r['lip']) ? 1 : 0, (int) ($r['flg'] ?? 0), $driver];
			unset($c);
		}
		foreach ($cars as &$c) {
			ksort($c['laps']);
			$c['laps'] = array_values($c['laps']);
		}
		unset($c);
		return array_values($cars);
	}

	/** "02:42.115", "00:02:42.115" or "1:02:42.1" → ms; null when it isn't a time. */
	public static function ms(mixed $t): ?int {
		if (!is_string($t) || !preg_match('/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/', trim($t), $m)) {
			return null;
		}
		return (int) round(((int) $m[1] * 3600 + (int) $m[2] * 60 + (float) $m[3]) * 1000);
	}
}
