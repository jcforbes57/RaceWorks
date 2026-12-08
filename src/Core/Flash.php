<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * One-time messages shown on the next page ("Track saved.").
 *
 * After a form POST we redirect (see Response::redirect), so the message has
 * to survive one hop. It rides in a short-lived cookie that the next page
 * reads and deletes. Messages are always escaped when displayed.
 *
 * The cookie is signed with the app key, so a message (and its Undo form)
 * planted by another app on the same host is ignored.
 */
final class Flash {
	private const COOKIE = 'rw_flash';
	private static ?array $pending = null;

	/**
	 * $undo: ['action' => path, 'fields' => [...]], a form the message offers
	 * as an Undo button (the opposite of what was just done).
	 */
	public static function set(string $message, string $type = 'ok', ?array $undo = null): void {
		if (headers_sent() || PHP_SAPI === 'cli') {
			return;
		}
		setcookie(self::COOKIE, self::encode(['t' => $type, 'm' => $message] + ($undo ? ['u' => $undo] : [])), [
			'expires' => time() + 60,
			'path' => cookie_path(),
			'secure' => is_https(),
			'httponly' => true,
			'samesite' => 'Lax',
		]);
	}

	/** Read and clear the message, if there is one. */
	public static function take(): ?array {
		if (self::$pending !== null) {
			return self::$pending ?: null;
		}
		self::$pending = [];
		$raw = $_COOKIE[self::COOKIE] ?? null;
		if (!is_string($raw)) {
			return null;
		}
		if (!headers_sent() && PHP_SAPI !== 'cli') {
			setcookie(self::COOKIE, '', ['expires' => time() - 3600, 'path' => cookie_path()]);
		}
		$data = self::decode($raw);
		if (!is_array($data) || !isset($data['m'])) {
			return null;
		}
		$type = in_array($data['t'] ?? '', ['ok', 'warn', 'error'], true) ? $data['t'] : 'ok';
		$undo = self::undo($data['u'] ?? null);
		self::$pending = ['type' => $type, 'message' => (string) $data['m'], 'undo' => $undo];
		return self::$pending;
	}

	/** The cookie value for a message: "signature|json". */
	public static function encode(array $data): string {
		$json = (string) json_encode($data);
		return self::sign($json) . '|' . $json;
	}

	/** The message in a cookie value, or null when it isn't one this app signed. */
	private static function decode(string $raw): ?array {
		[$sig, $json] = array_pad(explode('|', $raw, 2), 2, '');
		if (!hash_equals(self::sign($json), $sig)) {
			return null;
		}
		$data = json_decode($json, true);
		return is_array($data) ? $data : null;
	}

	private static function sign(string $json): string {
		return hash_hmac('sha256', 'flash|' . $json, app_key());
	}

	/** An undo form from the cookie, only if it posts to one of our own pages. */
	private static function undo(mixed $u): ?array {
		if (!is_array($u) || !is_string($u['action'] ?? null) || !is_array($u['fields'] ?? null)) {
			return null;
		}
		if (safe_next($u['action'], '') === '') {
			return null;
		}
		return ['action' => $u['action'], 'fields' => $u['fields']];
	}
}
