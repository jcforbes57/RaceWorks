<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\App;

/**
 * Finds an event's Race Monitor race by reading race-monitor.com/Live, the
 * public page that lists current and upcoming races. It's a scrape of a page
 * that isn't an API, so it can break when the page changes: when it does,
 * races() says so and the event form's field still takes a pasted link or
 * number. The list is cached ten minutes, shared by every team, in
 * weather_cache (a public fact about the world, not a team's data).
 */
final class RaceMonitorFinder {
	public const URL = 'https://www.race-monitor.com/Live';
	public const CACHE_KEY = 'rm-live';
	public const FRESH_SECONDS = 600;

	/** Words that say nothing about which track it is. */
	private const FILLER = ['the', 'of', 'at', 'de', 'da', 'do', 'del', 'and', 'circuit', 'raceway', 'speedway', 'motorsports', 'motorsport', 'park',
		'international', 'int', 'autodromo', 'full', 'course', 'track'];

	/**
	 * Every race on the page, as {id, name, series, track, start, end} (epoch
	 * seconds). `series` is the race's title ("WRL - Championship"), `name`
	 * "title @ track".
	 *
	 * @return list<array{id: string, name: string, series: string, track: string, start: int, end: int}>
	 */
	public static function parse(string $html): array {
		$races = [];
		foreach (array_slice(explode('onclick="raceClicked(', $html), 1) as $chunk) {
			if (!preg_match('/^(\d+),/', $chunk, $id) || !preg_match('/addCurrentDate\(' . $id[1] . ', (\d+), (\d+)\)/', $chunk, $span)) {
				continue;
			}
			$series = preg_match('/largeRaceText"><a[^>]*>(.*?)<\/a>/s', $chunk, $m) ? self::text($m[1]) : '';
			$track = preg_match('/@\s*<a[^>]*>(.*?)<\/a>/s', $chunk, $m) ? self::text($m[1]) : '';
			$races[] = ['id' => $id[1], 'name' => $track === '' ? $series : $series . ' @ ' . $track, 'series' => $series, 'track' => $track,
				'start' => (int) $span[1], 'end' => (int) $span[2]];
		}
		return $races;
	}

	private static function text(string $html): string {
		return trim(preg_replace('/\s+/', ' ', html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8')));
	}

	/**
	 * The races overlapping an event's days (a day's grace either side, in its
	 * zone), best match first. $event: start_date, end_date, zone, and
	 * optionally track_name, track_short, series_name, series_short. Each race
	 * gains score and best (true on the first when it's a real match).
	 */
	public static function rank(array $races, array $event): array {
		$zone = new \DateTimeZone($event['zone'] ?: 'UTC');
		$from = (new \DateTimeImmutable($event['start_date'] . ' 00:00:00', $zone))->modify('-1 day')->getTimestamp();
		$to = (new \DateTimeImmutable($event['end_date'] . ' 00:00:00', $zone))->modify('+2 days')->getTimestamp();
		$out = [];
		foreach ($races as $r) {
			if ($r['end'] <= $from || $r['start'] >= $to) {
				continue;
			}
			$out[] = $r + ['score' => round(self::trackScore($r['track'], [$event['track_name'] ?? null, $event['track_short'] ?? null]) + self::seriesBonus($r['series'], $event), 2)];
		}
		usort($out, fn ($a, $b) => [$b['score'], $a['start']] <=> [$a['score'], $b['start']]);
		foreach ($out as $i => &$r) {
			$r['best'] = $i === 0 && $r['score'] >= 0.5;
		}
		return $out;
	}

	/** 0 to 1: how likely a race's "@ Track" is the event's track (its name or short name). */
	private static function trackScore(string $raceTrack, array $names): float {
		$best = 0.0;
		$rawT = self::words($raceTrack);
		$tokT = self::distinct($rawT);
		foreach ($names as $name) {
			if ($name === null || trim((string) $name) === '') {
				continue;
			}
			$rawC = self::words((string) $name);
			$tokC = self::distinct($rawC);
			if (!$tokC || !$tokT) {
				continue;
			}
			$same = count(array_intersect($tokC, $tokT));
			$score = $same / count(array_unique([...$tokC, ...$tokT]));
			if ($tokC == $tokT) {
				$score = 1.0;
			} elseif ($same === min(count($tokC), count($tokT))) {
				$score = max($score, 0.85);   // one holds all of the other: "COTA Full" / "COTA"
			}
			// Initials: "COTA" is Circuit Of The Americas, "VIR" Virginia International Raceway.
			if (count($tokC) === 1 && $tokC[0] === self::initials($rawT) || count($tokT) === 1 && $tokT[0] === self::initials($rawC)) {
				$score = max($score, 0.95);
			}
			$best = max($best, $score);
		}
		return $best;
	}

	/** 0.5 when the event's series (its abbreviation as a word, or all of its name) is in the race's title. */
	private static function seriesBonus(string $title, array $event): float {
		$short = trim((string) ($event['series_short'] ?? ''));
		if ($short !== '' && preg_match('/\b' . preg_quote($short, '/') . '\b/iu', $title)) {
			return 0.5;
		}
		$name = self::distinct(self::words((string) ($event['series_name'] ?? '')));
		return $name && !array_diff($name, self::words($title)) ? 0.5 : 0.0;
	}

	/** Lower-case words, accents and punctuation gone. */
	private static function words(string $s): array {
		$s = function_exists('iconv') ? (string) @iconv('UTF-8', 'ASCII//TRANSLIT', $s) ?: $s : $s;
		return preg_split('/[^a-z0-9]+/', strtolower($s), -1, PREG_SPLIT_NO_EMPTY) ?: [];
	}

	/** Words that tell tracks apart (all of them if there are no others). */
	private static function distinct(array $words): array {
		$kept = array_values(array_diff($words, self::FILLER));
		return $kept ?: $words;
	}

	private static function initials(array $words): string {
		return implode('', array_map(fn ($w) => $w[0], $words));
	}

	// ── Fetching ────────────────────────────────────────────────────────────

	/**
	 * The current races: ['races' => [...]], or ['error' => why]. Cached ten
	 * minutes; a stale list is kept when Race Monitor can't be read. $get
	 * fetches the page (a test passes its own).
	 */
	public static function races(?callable $get = null): array {
		$cached = db()->one('SELECT fetched_at, body FROM weather_cache WHERE position_key = :k', ['k' => self::CACHE_KEY]);
		$list = $cached ? json_decode($cached['body'], true) : null;
		if (is_array($list) && strtotime($cached['fetched_at'] . ' UTC') > time() - self::FRESH_SECONDS) {
			return ['races' => $list];
		}
		$html = ($get ?? [self::class, 'get'])();
		$races = is_string($html) ? self::parse($html) : [];
		if (!$races) {
			App::log(new \RuntimeException(is_string($html) ? 'Race Monitor Live page parsed to no races (the page may have changed)' : 'Race Monitor Live page could not be fetched'));
			return is_array($list) ? ['races' => $list] : ['error' => 'Couldn\'t read Race Monitor\'s list; paste the link or number.'];
		}
		db()->run(
			'INSERT INTO weather_cache (position_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
			 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
			['k' => self::CACHE_KEY, 'b' => json_encode($races, JSON_UNESCAPED_UNICODE)],
		);
		return ['races' => $races];
	}

	private static function get(): ?string {
		$ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
		if (!function_exists('curl_init')) {
			$body = @file_get_contents(self::URL, false, stream_context_create(['http' => ['timeout' => 8, 'header' => "User-Agent: {$ua}\r\n"]]));
			return $body === false ? null : $body;
		}
		$ch = curl_init(self::URL);
		curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_USERAGENT => $ua, CURLOPT_FOLLOWLOCATION => true]);
		$body = curl_exec($ch);
		$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
		curl_close($ch);
		return is_string($body) && $status === 200 ? $body : null;
	}
}
