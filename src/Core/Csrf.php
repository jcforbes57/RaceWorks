<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Cross-site request forgery protection.
 *
 * The danger: another website could include a hidden form that posts to
 * RaceWorks, and the browser would send the user's cookie along with it. The
 * defence: every form here carries a token (csrf_field() in templates) that
 * other sites can't know, and every POST is rejected without it.
 *
 * The token is an HMAC of the session's token hash, signed with the app key.
 * It needs no storage of its own and changes whenever the session does.
 * Visitors who aren't signed in yet (login and setup pages) get a random
 * "rw_pre" cookie to tie the token to instead.
 */
final class Csrf {
	private static ?string $preId = null;

	public static function token(): string {
		$basis = Auth::sessionTokenHash() ?? 'pre|' . self::preSessionId();
		return hash_hmac('sha256', 'csrf|' . $basis, app_key());
	}

	public static function verify(mixed $token): bool {
		return is_string($token) && $token !== '' && hash_equals(self::token(), $token);
	}

	private static function preSessionId(): string {
		if (self::$preId !== null) {
			return self::$preId;
		}
		$id = $_COOKIE['rw_pre'] ?? '';
		if (!is_string($id) || !preg_match('/^[a-f0-9]{32}$/', $id)) {
			$id = bin2hex(random_bytes(16));
			if (!headers_sent() && PHP_SAPI !== 'cli') {
				setcookie('rw_pre', $id, [
					'expires' => 0,
					'path' => cookie_path(),
					'secure' => is_https(),
					'httponly' => true,
					'samesite' => 'Lax',
				]);
			}
			$_COOKIE['rw_pre'] = $id;
		}
		return self::$preId = $id;
	}
}
