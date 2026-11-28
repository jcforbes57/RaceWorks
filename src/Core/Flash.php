<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * One-time messages shown on the next page ("Track saved.").
 *
 * After a form POST we redirect (see Response::redirect), so the message has
 * to survive one hop. It rides in a short-lived cookie that the next page
 * reads and deletes. Messages are always escaped when displayed.
 */
final class Flash {
	private const COOKIE = 'rw_flash';
	private static ?array $pending = null;

	public static function set(string $message, string $type = 'ok'): void {
		if (headers_sent() || PHP_SAPI === 'cli') {
			return;
		}
		setcookie(self::COOKIE, (string) json_encode(['t' => $type, 'm' => $message]), [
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
		$data = json_decode($raw, true);
		if (!is_array($data) || !isset($data['m'])) {
			return null;
		}
		$type = in_array($data['t'] ?? '', ['ok', 'warn', 'error'], true) ? $data['t'] : 'ok';
		self::$pending = ['type' => $type, 'message' => (string) $data['m']];
		return self::$pending;
	}
}
