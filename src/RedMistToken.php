<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * A Red Mist access token for the browser's live timing (public/js/redmist.js),
 * minted from the team's Red Mist developer credentials with the OAuth
 * client-credentials grant. The secret never leaves the server: browsers get
 * only the short-lived token. One token is shared by every request, kept in
 * feed_cache until REFRESH_BEFORE_S before it expires. Without credentials in
 * config ('redmist' => ['client_id', 'client_secret']) there is no token and
 * the browser reads Red Mist anonymously, as Red Mist's own web app does.
 */
final class RedMistToken {
	public const TOKEN_URL = 'https://auth.redmist.racing/realms/redmist/protocol/openid-connect/token';
	public const REFRESH_BEFORE_S = 30;

	/**
	 * Posts the form to the token endpoint: fn (string $url, array $form): ?array
	 * returning ['status' => int, 'body' => string], or null when it can't be
	 * reached. Null uses curl; tests put a fake endpoint here.
	 */
	public static ?\Closure $post = null;

	/** Credentials are set and the API is Red Mist's own (RedMistApi): never sent to a stand-in. */
	public static function configured(): bool {
		return RedMistApi::official() && trim((string) config('redmist.client_id', '')) !== '' && trim((string) config('redmist.client_secret', '')) !== '';
	}

	/**
	 * ['token' => string, 'expires_utc' => 'Y-m-d\TH:i:s\Z'], or null when
	 * there are no credentials or Red Mist refused or couldn't be reached.
	 */
	public static function get(?int $now = null): ?array {
		if (!self::configured()) {
			return null;
		}
		$now ??= time();
		$row = db()->one('SELECT body FROM feed_cache WHERE cache_key = :k', ['k' => self::cacheKey()]);
		$kept = $row ? json_decode((string) $row['body'], true) : null;
		if (is_array($kept) && isset($kept['token'], $kept['expires']) && (int) $kept['expires'] - self::REFRESH_BEFORE_S > $now) {
			return self::shape($kept);
		}
		$fresh = self::mint($now);
		if ($fresh === null) {
			return null;
		}
		db()->run(
			'INSERT INTO feed_cache (cache_key, fetched_at, body) VALUES (:k, UTC_TIMESTAMP(), :b)
			 ON DUPLICATE KEY UPDATE fetched_at = VALUES(fetched_at), body = VALUES(body)',
			['k' => self::cacheKey(), 'b' => json_encode($fresh)],
		);
		return self::shape($fresh);
	}

	/** The kept token's key, per client id: new credentials never get the old ones' token. */
	private static function cacheKey(): string {
		return 'redmist-token:' . substr(hash('sha256', (string) config('redmist.client_id')), 0, 16);
	}

	/** @return array{token: string, expires: int}|null */
	private static function mint(int $now): ?array {
		$form = [
			'grant_type' => 'client_credentials',
			'client_id' => (string) config('redmist.client_id'),
			'client_secret' => (string) config('redmist.client_secret'),
		];
		$url = (string) config('redmist.token_url', self::TOKEN_URL);
		$r = self::$post ? (self::$post)($url, $form) : self::curlPost($url, $form);
		if (!$r || (int) $r['status'] !== 200) {
			error_log(gmdate('Y-m-d\TH:i:s\Z') . ' Red Mist token: ' . ($r ? 'refused (' . (int) $r['status'] . ')' : 'unreachable'));
			return null;
		}
		$body = json_decode((string) $r['body'], true);
		$token = is_array($body) ? (string) ($body['access_token'] ?? '') : '';
		$life = is_array($body) ? (int) ($body['expires_in'] ?? 0) : 0;
		if ($token === '' || $life <= self::REFRESH_BEFORE_S) {
			error_log(gmdate('Y-m-d\TH:i:s\Z') . ' Red Mist token: the answer had no usable token');
			return null;
		}
		return ['token' => $token, 'expires' => $now + $life];
	}

	private static function shape(array $t): array {
		return ['token' => (string) $t['token'], 'expires_utc' => gmdate('Y-m-d\TH:i:s\Z', (int) $t['expires'])];
	}

	private static function curlPost(string $url, array $form): ?array {
		if (!function_exists('curl_init')) {
			return null;
		}
		$ch = curl_init($url);
		curl_setopt_array($ch, [
			CURLOPT_POST => true,
			CURLOPT_POSTFIELDS => http_build_query($form),
			CURLOPT_HTTPHEADER => ['Content-Type: application/x-www-form-urlencoded', 'Accept: application/json'],
			CURLOPT_RETURNTRANSFER => true,
			CURLOPT_TIMEOUT => 8,
			CURLOPT_CONNECTTIMEOUT => 4,
			CURLOPT_USERAGENT => 'RaceWorks',
		]);
		$body = curl_exec($ch);
		$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
		curl_close($ch);
		return is_string($body) ? ['status' => $status, 'body' => $body] : null;
	}
}
