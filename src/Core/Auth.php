<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Sign-in, sessions and "who is this request from".
 *
 * Same approach as ShopWorks' auth.php: on sign-in we make a random token, put
 * it in a cookie, and store only its SHA-256 hash in user_sessions. A stolen
 * database copy therefore holds no usable tokens, and revoking a session is
 * one UPDATE. PHP's built-in sessions aren't used: on shared hosting their
 * files can be cleaned up by other sites' garbage collection, which logs
 * people out at random.
 *
 * Cookies:
 *   - A browser can send several cookies with the same name (from
 *     different paths; ShopWorks #418). Every value sent is tried, not just the first.
 *   - Our cookie is named rw_session (not sw_session) and scoped to the
 *     app's own path, so RaceWorks and ShopWorks on one domain never collide.
 */
final class Auth {
	public const COOKIE = 'rw_session';
	private const LIFETIME_SECONDS = 30 * 86400;
	private const RENEW_AFTER_SECONDS = 300;
	private const FAIL_WINDOW_SECONDS = 15 * 60;
	private const MAX_FAILS_PER_EMAIL = 8;
	private const MAX_FAILS_PER_IP = 40;

	private static ?array $user = null;
	private static ?array $session = null;
	private static ?array $team = null;
	private static ?array $membership = null;
	private static ?array $memberships = null;
	private static ?bool $siteAdmin = null;   // isSiteAdmin(), read once per request

	/** Try to sign in. Returns an error message, or null on success. */
	public static function attempt(Request $request, string $email, string $password): ?string {
		$db = db();
		$email = strtolower(trim($email));
		$since = gmdate('Y-m-d H:i:s', time() - self::FAIL_WINDOW_SECONDS);

		// Slow down password guessing: a handful of misses per email (or a few
		// dozen per network address) locks sign-in for 15 minutes.
		$emailFails = (int) $db->value(
			'SELECT COUNT(*) FROM login_attempts WHERE email = :email AND succeeded = 0 AND attempted_at > :since',
			['email' => $email, 'since' => $since],
		);
		$ipFails = (int) $db->value(
			'SELECT COUNT(*) FROM login_attempts WHERE ip_address = :ip AND succeeded = 0 AND attempted_at > :since',
			['ip' => $request->ip(), 'since' => $since],
		);
		if ($emailFails >= self::MAX_FAILS_PER_EMAIL || $ipFails >= self::MAX_FAILS_PER_IP) {
			return 'Too many failed sign-in attempts. Wait 15 minutes and try again.';
		}

		$user = $db->one('SELECT * FROM users WHERE email = :email', ['email' => $email]);
		if ($user === null) {
			// Spend the same time as a real check so response timing doesn't
			// reveal which emails have accounts.
			password_hash($password, PASSWORD_DEFAULT);
			$ok = false;
		} else {
			$ok = (bool) $user['is_active'] && password_verify($password, $user['password_hash']);
		}

		$db->insert('login_attempts', [
			'id' => Uuid::v7(),
			'email' => substr($email, 0, 190),
			'ip_address' => $request->ip(),
			'succeeded' => $ok ? 1 : 0,
			'attempted_at' => gmdate('Y-m-d H:i:s'),
		]);
		if (!$ok) {
			return 'Wrong email or password.';
		}

		// PHP's default algorithm gets stronger over time; upgrade old hashes quietly.
		if (password_needs_rehash($user['password_hash'], PASSWORD_DEFAULT)) {
			$db->update('users', ['password_hash' => password_hash($password, PASSWORD_DEFAULT)], ['id' => $user['id']]);
		}
		$db->update('users', ['last_login_at' => gmdate('Y-m-d H:i:s')], ['id' => $user['id']]);

		$teamId = $db->value(
			'SELECT team_id FROM team_members WHERE user_id = :user ORDER BY created_at LIMIT 1',
			['user' => $user['id']],
		);
		self::startSession($request, $user['id'], $teamId === null ? null : (string) $teamId);
		return null;
	}

	/** Create a session row and the cookie that points at it. */
	public static function startSession(Request $request, string $userId, ?string $teamId): void {
		$raw = bin2hex(random_bytes(32));
		$now = time();
		db()->insert('user_sessions', [
			'id' => Uuid::v7(),
			'user_id' => $userId,
			'team_id' => $teamId,
			'token_hash' => hash('sha256', $raw),
			'ip_address' => $request->ip(),
			'user_agent' => $request->userAgent(),
			'created_at' => gmdate('Y-m-d H:i:s', $now),
			'last_seen_at' => gmdate('Y-m-d H:i:s', $now),
			'expires_at' => gmdate('Y-m-d H:i:s', $now + self::LIFETIME_SECONDS),
		]);
		self::setCookie($raw, $request->isHttps(), $now + self::LIFETIME_SECONDS);
		// Make the new session visible to the rest of this request too.
		self::loadFromToken($raw);
	}

	/** Is this request signed in? Loads the user, team and role if so. */
	public static function check(Request $request): bool {
		foreach (self::cookieValues(self::COOKIE) as $raw) {
			if (self::loadFromToken($raw)) {
				return true;
			}
		}
		return false;
	}

	private static function loadFromToken(string $raw): bool {
		if (!preg_match('/^[a-f0-9]{64}$/', $raw)) {
			return false;
		}
		$row = db()->one(
			'SELECT s.*, u.email, u.name, u.is_active, u.force_password_change
			 FROM user_sessions s
			 JOIN users u ON u.id = s.user_id
			 WHERE s.token_hash = :hash',
			['hash' => hash('sha256', $raw)],
		);
		$now = gmdate('Y-m-d H:i:s');
		if ($row === null || $row['revoked_at'] !== null || $row['expires_at'] < $now || !$row['is_active']) {
			return false;
		}

		// Sliding expiry: each visit pushes expiry out again, at most every 5 minutes
		// so we aren't writing to the database on every click.
		if (strtotime($row['last_seen_at']) < time() - self::RENEW_AFTER_SECONDS) {
			db()->update('user_sessions', [
				'last_seen_at' => $now,
				'expires_at' => gmdate('Y-m-d H:i:s', time() + self::LIFETIME_SECONDS),
			], ['id' => $row['id']]);
		}

		self::$session = $row;
		self::$siteAdmin = null;
		self::$user = [
			'id' => $row['user_id'],
			'email' => $row['email'],
			'name' => $row['name'],
			'force_password_change' => (bool) $row['force_password_change'],
		];
		self::loadTeam($row['team_id']);
		return true;
	}

	private static function loadTeam(?string $preferredTeamId): void {
		self::$memberships = db()->all(
			'SELECT m.id AS membership_id, m.role, m.person_id, t.*
			 FROM team_members m
			 JOIN teams t ON t.id = m.team_id
			 WHERE m.user_id = :user
			 ORDER BY t.name',
			['user' => self::$user['id']],
		);
		$chosen = null;
		foreach (self::$memberships as $membership) {
			if ($membership['id'] === $preferredTeamId) {
				$chosen = $membership;
				break;
			}
		}
		$chosen ??= self::$memberships[0] ?? null;
		self::$membership = $chosen;
		self::$team = $chosen;
		if ($chosen !== null && $chosen['id'] !== $preferredTeamId) {
			db()->update('user_sessions', ['team_id' => $chosen['id']], ['id' => self::$session['id']]);
		}
	}

	public static function switchTeam(string $teamId): bool {
		foreach (self::$memberships ?? [] as $membership) {
			if ($membership['id'] === $teamId) {
				db()->update('user_sessions', ['team_id' => $teamId], ['id' => self::$session['id']]);
				self::$membership = $membership;
				self::$team = $membership;
				return true;
			}
		}
		return false;
	}

	public static function logout(Request $request): void {
		if (self::$session !== null) {
			db()->update('user_sessions', ['revoked_at' => gmdate('Y-m-d H:i:s')], ['id' => self::$session['id']]);
		}
		self::setCookie('', $request->isHttps(), time() - 3600);
		self::$session = self::$user = self::$team = self::$membership = self::$memberships = null;
		self::$siteAdmin = null;
	}

	/** Sign out every other device after a password change. */
	public static function revokeOtherSessions(): void {
		if (self::$session === null) {
			return;
		}
		db()->run(
			'UPDATE user_sessions SET revoked_at = :now WHERE user_id = :user AND id <> :id AND revoked_at IS NULL',
			['now' => gmdate('Y-m-d H:i:s'), 'user' => self::$user['id'], 'id' => self::$session['id']],
		);
	}

	public static function user(): ?array {
		return self::$user;
	}

	public static function userId(): ?string {
		return self::$user['id'] ?? null;
	}

	/** The current team's row (teams.*), or null for a user with no team yet. */
	public static function team(): ?array {
		return self::$team;
	}

	public static function teamId(): ?string {
		return self::$team['id'] ?? null;
	}

	public static function role(): ?string {
		return self::$membership['role'] ?? null;
	}

	/** The people row linked to this user's membership, if any. */
	public static function personId(): ?string {
		return self::$membership['person_id'] ?? null;
	}

	/** @return array[] every team this user belongs to (for the team switcher). */
	public static function memberships(): array {
		return self::$memberships ?? [];
	}

	public static function can(string $permission): bool {
		return Perm::roleCan(self::role(), $permission);
	}

	/**
	 * A RaceWorks admin (users.is_site_admin): may see every team and create new ones (/admin). Not a team role, so
	 * can() never consults it. Read on first use rather than with the session, so that signing in, and with it the
	 * page that runs migration 059, keeps working on a database that doesn't have the column yet.
	 */
	public static function isSiteAdmin(): bool {
		if (self::$user === null) {
			return false;
		}
		if (self::$siteAdmin === null) {
			try {
				self::$siteAdmin = (bool) db()->value('SELECT is_site_admin FROM users WHERE id = :id', ['id' => self::$user['id']]);
			} catch (\PDOException) {
				self::$siteAdmin = false;   // migration 059 not run yet
			}
		}
		return self::$siteAdmin;
	}

	/** Basis for form tokens (see Csrf). Never the raw cookie value. */
	public static function sessionTokenHash(): ?string {
		return self::$session['token_hash'] ?? null;
	}

	/**
	 * Public pages (a shared event doc) have no signed-in user but still need
	 * the owning team's units and time zone for formatting. This sets the team
	 * for display only: can() stays false because there is no role.
	 */
	public static function useTeamForDisplay(array $team): void {
		self::$team = $team;
		self::$membership = null;
	}

	/** Forget the in-memory user (tests use this between simulated requests). */
	public static function reset(): void {
		self::$session = self::$user = self::$team = self::$membership = self::$memberships = null;
		self::$siteAdmin = null;
	}

	private static function setCookie(string $value, bool $secure, int $expires): void {
		if (headers_sent() || PHP_SAPI === 'cli') {
			return;
		}
		setcookie(self::COOKIE, $value, [
			'expires' => $expires,
			'path' => cookie_path(),
			'secure' => $secure,
			'httponly' => true,      // JavaScript can't read it, so injected scripts can't steal it
			'samesite' => 'Lax',     // other sites can't make the browser send it with their forms
		]);
	}

	/**
	 * Every value the browser sent for a cookie name. $_COOKIE keeps only the
	 * first one, which is how ShopWorks #418 happened.
	 */
	public static function cookieValues(string $name): array {
		$values = [];
		$header = (string) ($_SERVER['HTTP_COOKIE'] ?? '');
		foreach (explode(';', $header) as $pair) {
			[$key, $value] = array_pad(explode('=', trim($pair), 2), 2, '');
			if ($key === $name && $value !== '') {
				$values[] = urldecode($value);
			}
		}
		if (isset($_COOKIE[$name]) && is_string($_COOKIE[$name])) {
			$values[] = $_COOKIE[$name];
		}
		return array_values(array_unique($values));
	}
}
