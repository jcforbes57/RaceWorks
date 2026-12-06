<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;

/**
 * Per-login settings that follow a person across devices (user_prefs). Each
 * key has a validator that returns the canonical value to store, or null for
 * a document it won't accept; the value is never trusted as sent.
 *
 * "sheet-layout": which header boxes, panels and lap-table columns the run
 * sheet shows (public/js/sheet-layout.js owns the meaning of the names; the
 * server only checks the shape and the size).
 */
final class UserPrefs {
	public const SHEET_LAYOUT = 'sheet-layout';
	public const MAX_BYTES = 4096;
	private const PRESETS = ['focused', 'dense', 'custom'];
	private const MAPS = ['boxes', 'panels', 'columns'];
	private const FLAGS = ['timeline', 'lapClock', 'lapSectors'];
	private const MAX_ENTRIES = 64;

	/** The stored value for a user, or null when none was saved (or it no longer validates). */
	public static function get(Db $db, string $userId, string $key): ?array {
		$raw = $db->value('SELECT json FROM user_prefs WHERE user_id = :u AND pref_key = :k', ['u' => $userId, 'k' => $key]);
		$doc = is_string($raw) ? json_decode($raw, true) : null;
		return is_array($doc) ? self::clean($key, $doc) : null;
	}

	/** Store a value for this user and key. False when the document is not acceptable. */
	public static function set(Db $db, string $userId, string $key, array $doc): bool {
		$clean = self::clean($key, $doc);
		if ($clean === null) {
			return false;
		}
		$json = json_encode($clean, JSON_UNESCAPED_UNICODE);
		if ($json === false || strlen($json) > self::MAX_BYTES) {
			return false;
		}
		$db->run(
			'INSERT INTO user_prefs (user_id, pref_key, json, updated_at) VALUES (:u, :k, :j, :now)
			 ON DUPLICATE KEY UPDATE json = VALUES(json), updated_at = VALUES(updated_at)',
			['u' => $userId, 'k' => $key, 'j' => $json, 'now' => gmdate('Y-m-d H:i:s')],
		);
		return true;
	}

	/** The canonical form of a value for a key, or null if it isn't acceptable. */
	public static function clean(string $key, array $doc): ?array {
		return $key === self::SHEET_LAYOUT ? self::cleanLayout($doc) : null;
	}

	private static function cleanLayout(array $doc): ?array {
		$out = [];
		if (!isset($doc['preset']) || !is_string($doc['preset']) || !in_array($doc['preset'], self::PRESETS, true)) {
			return null;
		}
		$out['preset'] = $doc['preset'];
		foreach (self::FLAGS as $flag) {
			if (array_key_exists($flag, $doc)) {
				if (!is_bool($doc[$flag])) {
					return null;
				}
				$out[$flag] = $doc[$flag];
			}
		}
		foreach (self::MAPS as $map) {
			if (!array_key_exists($map, $doc)) {
				continue;
			}
			if (!is_array($doc[$map]) || count($doc[$map]) > self::MAX_ENTRIES) {
				return null;
			}
			$clean = [];
			foreach ($doc[$map] as $name => $on) {
				if (!is_string($name) || !preg_match('/^[A-Za-z0-9_]{1,32}$/', $name) || !is_bool($on)) {
					return null;
				}
				$clean[$name] = $on;
			}
			$out[$map] = (object) $clean;
		}
		return json_decode((string) json_encode($out), true);
	}
}
