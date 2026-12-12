<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * Forecasts by track position, from Open-Meteo (free, no key; hourly for 16
 * days ahead).
 *
 * One fetch per position is kept 30 minutes in weather_cache and shared by
 * every page and screen; if Open-Meteo can't be reached the last forecast is
 * used, however old, rather than none. A track without coordinates is
 * looked up once by city and the result saved on the track.
 *
 * Everything comes back in metric (°C, km/h, mm) with Unix times; pages
 * convert to the team's units.
 */
final class Weather {
	private const API = 'https://api.open-meteo.com/v1/forecast';
	private const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
	private const FRESH_SECONDS = 1800;
	public const DAYS_AHEAD = 16;
	/** Chance of rain (%) from which an hour counts as wet. */
	public const WET_PCT = 40;

	/**
	 * WMO weather codes → [label, icon]. Icons are public/img/weather/{icon}.svg;
	 * "sun" and "partly" have night versions (moon) for hours after dark.
	 */
	public const CODES = [
		0 => ['Clear', 'sun'], 1 => ['Mostly clear', 'partly'], 2 => ['Partly cloudy', 'partly'], 3 => ['Overcast', 'cloud'],
		45 => ['Fog', 'fog'], 48 => ['Freezing fog', 'fog'],
		51 => ['Light drizzle', 'drizzle'], 53 => ['Drizzle', 'drizzle'], 55 => ['Heavy drizzle', 'drizzle'],
		56 => ['Freezing drizzle', 'drizzle'], 57 => ['Freezing drizzle', 'drizzle'],
		61 => ['Light rain', 'rain'], 63 => ['Rain', 'rain'], 65 => ['Heavy rain', 'rain'],
		66 => ['Freezing rain', 'rain'], 67 => ['Freezing rain', 'rain'],
		71 => ['Light snow', 'snow'], 73 => ['Snow', 'snow'], 75 => ['Heavy snow', 'snow'], 77 => ['Snow grains', 'snow'],
		80 => ['Rain showers', 'rain'], 81 => ['Rain showers', 'rain'], 82 => ['Heavy showers', 'rain'],
		85 => ['Snow showers', 'snow'], 86 => ['Snow showers', 'snow'],
		95 => ['Thunderstorms', 'thunder'], 96 => ['Thunderstorms, hail', 'thunder'], 99 => ['Thunderstorms, hail', 'thunder'],
	];

	/** The forecast for a track, or null (no position found, or never reachable). */
	public static function forTrack(Scope $s, ?array $track): ?array {
		if (!$track) {
			return null;
		}
		[$lat, $lon] = self::position($s, $track);
		if ($lat === null) {
			return null;
		}
		return self::forecast($lat, $lon, $track['timezone'] ?: 'UTC');
	}

	/** Saved coordinates, else a one-time lookup by city that's saved on the track. */
	public static function position(Scope $s, array $track): array {
		if ($track['latitude'] !== null && $track['longitude'] !== null) {
			return [(float) $track['latitude'], (float) $track['longitude']];
		}
		if (trim((string) $track['city']) === '') {
			return [null, null];
		}
		$found = self::lookup((string) $track['city'], (string) ($track['country'] ?? ''), (string) ($track['timezone'] ?? ''));
		if ($found && ($track['team_id'] ?? null) === $s->teamId()) {
			$s->update('tracks', $track['id'], ['latitude' => $found[0], 'longitude' => $found[1]], false);
		} elseif ($found && (int) ($track['is_shared'] ?? 0) === 1) {
			// A shared track found by another team's lookup: fill its blank position for everyone, never overwrite one.
			$s->db()->run('UPDATE tracks SET latitude = :la, longitude = :lo WHERE id = :id AND is_shared = 1 AND latitude IS NULL AND longitude IS NULL',
				['la' => $found[0], 'lo' => $found[1], 'id' => $track['id']]);
		}
		return $found ?? [null, null];
	}

	/**
	 * Open-Meteo's place search by name; of the matches, the one in the
	 * track's time zone (there are many Altons), else the most populous.
	 */
	public static function lookup(string $city, string $country, string $timezone): ?array {
		$q = ['name' => $city, 'count' => 10, 'format' => 'json'];
		if (preg_match('/^[A-Z]{2}$/', strtoupper($country))) {
			$q['countryCode'] = strtoupper($country);
		}
		$body = self::get(self::GEO . '?' . http_build_query($q));
		$results = $body ? (json_decode($body, true)['results'] ?? []) : [];
		if (!$results) {
			return null;
		}
		$inZone = array_values(array_filter($results, fn ($r) => ($r['timezone'] ?? '') === $timezone));
		$pick = $inZone ?: $results;
		usort($pick, fn ($a, $b) => ($b['population'] ?? 0) <=> ($a['population'] ?? 0));
		return [round((float) $pick[0]['latitude'], 6), round((float) $pick[0]['longitude'], 6)];
	}

	/** Hourly and daily forecast for a position, cached; null if never fetched. */
	public static function forecast(float $lat, float $lon, string $timezone): ?array {
		$key = sprintf('%.2f,%.2f', $lat, $lon);
		$cached = db()->one('SELECT fetched_at, body FROM weather_cache WHERE position_key = :k', ['k' => $key]);
		if ($cached && strtotime($cached['fetched_at'] . ' UTC') > time() - self::FRESH_SECONDS) {
			return json_decode($cached['body'], true);
		}
		$body = self::get(self::API . '?' . http_build_query([
			'latitude' => $lat,
			'longitude' => $lon,
			'hourly' => 'temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day',
			'daily' => 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,wind_direction_10m_dominant,sunrise,sunset',
			'forecast_days' => self::DAYS_AHEAD,
			'past_days' => 1,
			'timezone' => $timezone,
			'timeformat' => 'unixtime',
		]));
		$data = $body ? json_decode($body, true) : null;
		if (!is_array($data) || empty($data['hourly']['time'])) {
			return $cached ? json_decode($cached['body'], true) : null;   // stale beats nothing
		}
		db()->run(
			'INSERT INTO weather_cache (position_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
			 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
			['k' => $key, 'b' => $body],
		);
		return $data;
	}

	/** The forecast hour containing Unix time $t, or null if outside the forecast. */
	public static function hour(array $fc, int $t): ?array {
		$times = $fc['hourly']['time'];
		$i = null;
		foreach ($times as $n => $ts) {
			if ($ts <= $t) {
				$i = $n;
			} else {
				break;
			}
		}
		if ($i === null || $t >= end($times) + 3600) {
			return null;
		}
		return self::row($fc['hourly'], $i);
	}

	/**
	 * Wet spells between two times: [['from' => ts, 'to' => ts]], where an
	 * hour is wet at WET_PCT% chance of rain or more, or with 0.2 mm or more.
	 */
	public static function spells(array $fc, int $from, int $to): array {
		$h = $fc['hourly'];
		$out = [];
		$open = null;
		foreach ($h['time'] as $i => $ts) {
			if ($ts + 3600 <= $from || $ts >= $to) {
				continue;
			}
			$wet = ($h['precipitation_probability'][$i] ?? 0) >= self::WET_PCT || ($h['precipitation'][$i] ?? 0) >= 0.2;
			if ($wet && $open === null) {
				$open = max($ts, $from);
			} elseif (!$wet && $open !== null) {
				$out[] = ['from' => $open, 'to' => $ts];
				$open = null;
			}
		}
		if ($open !== null) {
			$out[] = ['from' => $open, 'to' => min($to, end($h['time']) + 3600)];
		}
		return $out;
	}

	/** Daily rows for 'Y-m-d' dates (track local), null for days outside the forecast. */
	public static function days(array $fc, array $dates, string $timezone): array {
		$byDate = [];
		$d = $fc['daily'];
		foreach ($d['time'] as $i => $ts) {
			$date = (new \DateTimeImmutable('@' . $ts))->setTimezone(new \DateTimeZone($timezone))->format('Y-m-d');
			$code = (int) $d['weather_code'][$i];
			$byDate[$date] = [
				'date' => $date,
				'code' => $code,
				'label' => self::CODES[$code][0] ?? 'Unknown',
				'icon' => self::CODES[$code][1] ?? 'cloud',
				'max_c' => $d['temperature_2m_max'][$i],
				'min_c' => $d['temperature_2m_min'][$i],
				'rain_pct' => $d['precipitation_probability_max'][$i],
				'wind_kmh' => $d['wind_speed_10m_max'][$i],
				'wind_deg' => $d['wind_direction_10m_dominant'][$i],
				'sunrise' => $d['sunrise'][$i],
				'sunset' => $d['sunset'][$i],
			];
		}
		$out = [];
		foreach ($dates as $date) {
			$out[$date] = $byDate[$date] ?? null;
		}
		return $out;
	}

	/** One hour as a plain row. */
	private static function row(array $h, int $i): array {
		$code = (int) $h['weather_code'][$i];
		$icon = self::CODES[$code][1] ?? 'cloud';
		if (empty($h['is_day'][$i]) && in_array($icon, ['sun', 'partly'], true)) {
			$icon .= '-night';
		}
		return [
			'time' => $h['time'][$i],
			'code' => $code,
			'label' => self::CODES[$code][0] ?? 'Unknown',
			'icon' => $icon,
			'temp_c' => $h['temperature_2m'][$i],
			'rain_pct' => $h['precipitation_probability'][$i],
			'rain_mm' => $h['precipitation'][$i],
			'wind_kmh' => $h['wind_speed_10m'][$i],
			'gust_kmh' => $h['wind_gusts_10m'][$i],
			'wind_deg' => $h['wind_direction_10m'][$i],
		];
	}

	/** Where the wind comes from, as a 16-point compass: 200° → "SSW". */
	public static function compass(?float $deg): string {
		if ($deg === null) {
			return '';
		}
		$points = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
		return $points[(int) round(fmod($deg + 360, 360) / 22.5) % 16];
	}

	/** Wind speed in the team's unit: mph when distances are in miles. */
	public static function wind(?float $kmh): string {
		if ($kmh === null) {
			return '';
		}
		return distance_unit() === 'mi' ? round($kmh / 1.609344) . ' mph' : round($kmh) . ' km/h';
	}

	private static function get(string $url): ?string {
		if (!function_exists('curl_init')) {
			$ctx = stream_context_create(['http' => ['timeout' => 8, 'header' => "User-Agent: RaceWorks\r\n"]]);
			$body = @file_get_contents($url, false, $ctx);
			return $body === false ? null : $body;
		}
		$ch = curl_init($url);
		curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_USERAGENT => 'RaceWorks']);
		$body = curl_exec($ch);
		$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
		curl_close($ch);
		return is_string($body) && $status === 200 ? $body : null;
	}
}
