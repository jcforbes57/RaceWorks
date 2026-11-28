<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * UUIDv7 ids, e.g. 0193f6a2-7c4e-7b1a-9f3d-2c5e8a1b4d60.
 *
 * Why not AUTO_INCREMENT? A phone that is offline in the paddock can't ask the
 * database for the next number, but it can make a UUID itself and sync later
 * with no chance of two devices picking the same id. Version 7 puts the
 * creation time in the first 48 bits, so ids sort roughly by age and keep
 * InnoDB's indexes tidy. public/js/rw.js has the same generator for browsers.
 */
final class Uuid {
	public static function v7(): string {
		$ms = (int) floor(microtime(true) * 1000);
		// 48-bit big-endian millisecond timestamp, then 80 random bits.
		$bytes = substr(pack('J', $ms), 2, 6) . random_bytes(10);
		$bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x70); // version 7
		$bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80); // RFC 4122 variant
		$hex = bin2hex($bytes);
		return substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-' . substr($hex, 12, 4) . '-'
			. substr($hex, 16, 4) . '-' . substr($hex, 20, 12);
	}

	public static function valid(?string $value): bool {
		return is_string($value)
			&& preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $value) === 1;
	}
}
