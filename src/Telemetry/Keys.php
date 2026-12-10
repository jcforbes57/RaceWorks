<?php
declare(strict_types=1);

namespace RaceWorks\Telemetry;

use RaceWorks\Core\Db;

/** Bridge keys for the telemetry endpoint, and reading a batch's body. */
final class Keys {
	public static function newKey(): string {
		return 'rwt_' . bin2hex(random_bytes(24));
	}

	public static function keyHash(string $raw): string {
		return hash('sha256', $raw);
	}

	/** The unrevoked key row for a raw key, or null. Records when it was last used. */
	public static function keyFor(Db $db, ?string $raw): ?array {
		$raw = trim((string) $raw);
		if ($raw === '' || strlen($raw) > 200) {
			return null;
		}
		$key = $db->one('SELECT id, team_id FROM telemetry_keys WHERE key_hash = :h AND revoked_at IS NULL', ['h' => self::keyHash($raw)]);
		if ($key !== null) {
			$db->run('UPDATE telemetry_keys SET last_used_at = :now WHERE id = :id', ['now' => gmdate('Y-m-d H:i:s'), 'id' => $key['id']]);
		}
		return $key;
	}

	/**
	 * Decode a request body (gzip or plain JSON) into a batch array, or null
	 * when it isn't JSON or is over $maxBytes once unzipped. Unzipping goes
	 * in chunks and stops at the limit, so a small body that would inflate
	 * to gigabytes can't exhaust memory.
	 */
	public static function decodeBody(string $body, ?string $encoding, int $maxBytes = 10_000_000): ?array {
		if (stripos((string) $encoding, 'gzip') !== false || str_starts_with($body, "\x1f\x8b")) {
			$ctx = @inflate_init(ZLIB_ENCODING_GZIP);
			if ($ctx === false) {
				return null;
			}
			$out = '';
			foreach (str_split($body, 8192) as $chunk) {
				$part = @inflate_add($ctx, $chunk, ZLIB_SYNC_FLUSH);
				if ($part === false) {
					return null;
				}
				$out .= $part;
				if (strlen($out) > $maxBytes) {
					return null;
				}
			}
			$body = $out;
		} elseif (strlen($body) > $maxBytes) {
			return null;
		}
		$batch = json_decode($body, true);
		return is_array($batch) ? $batch : null;
	}
}
