<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Reading from other sites (Google Sheets, forecasts), with a shared cache:
 * one fetch per key per $seconds, whoever asks, so ten screens polling the
 * same sheet cost one request. If the site can't be reached the last copy is
 * used, however old, rather than nothing.
 */
final class Http {
	/** Tests put a fake site here: fn (string $url): ?string. Null reads the real one. */
	public static ?\Closure $fetch = null;

	public static function get(string $url, int $timeout = 8): ?string {
		if (self::$fetch !== null) {
			return (self::$fetch)($url);
		}
		if (!function_exists('curl_init')) {
			$ctx = stream_context_create(['http' => ['timeout' => $timeout, 'header' => "User-Agent: RaceWorks\r\n"]]);
			$body = @file_get_contents($url, false, $ctx);
			return $body === false ? null : $body;
		}
		$ch = curl_init($url);
		curl_setopt_array($ch, [
			CURLOPT_RETURNTRANSFER => true,
			CURLOPT_FOLLOWLOCATION => true,
			CURLOPT_MAXREDIRS => 3,
			CURLOPT_TIMEOUT => $timeout,
			CURLOPT_CONNECTTIMEOUT => 4,
			CURLOPT_USERAGENT => 'RaceWorks',
		]);
		$body = curl_exec($ch);
		$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
		curl_close($ch);
		return is_string($body) && $status === 200 ? $body : null;
	}

	/**
	 * $url's body, from feed_cache when fetched in the last $seconds.
	 * Returns ['body' => ?string, 'fetched_at' => ?int (Unix), 'stale' => bool].
	 */
	public static function cached(string $key, string $url, int $seconds): array {
		$key = substr($key, 0, 80);
		$row = db()->one('SELECT fetched_at, body FROM feed_cache WHERE cache_key = :k', ['k' => $key]);
		$at = $row ? strtotime($row['fetched_at'] . ' UTC') : null;
		if ($row && $at > time() - $seconds) {
			return ['body' => $row['body'], 'fetched_at' => $at, 'stale' => false];
		}
		$body = self::get($url);
		if ($body === null) {
			return ['body' => $row['body'] ?? null, 'fetched_at' => $at, 'stale' => true];
		}
		db()->run(
			'INSERT INTO feed_cache (cache_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
			 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
			['k' => $key, 'b' => $body],
		);
		return ['body' => $body, 'fetched_at' => time(), 'stale' => false];
	}
}
