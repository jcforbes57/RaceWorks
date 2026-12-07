<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Encryption for the few fields that would hurt if leaked: travel ID numbers
 * (TSA Known Traveler) and airline/hotel/rental loyalty numbers.
 *
 * Uses AES-256-GCM from PHP's openssl extension, which every cPanel PHP build
 * includes. GCM also detects tampering: a modified value fails to decrypt
 * rather than turning into garbage. The key is derived from config's app_key,
 * so a copy of the database alone reveals nothing.
 *
 * Stored format: "v1:" + base64(12-byte IV + 16-byte tag + ciphertext).
 * The version prefix leaves room to change algorithms later.
 */
final class Crypto {
	public static function encrypt(#[\SensitiveParameter] ?string $plain): ?string {
		if ($plain === null || $plain === '') {
			return null;
		}
		$iv = random_bytes(12);
		$tag = '';
		$cipher = openssl_encrypt($plain, 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, $iv, $tag);
		if ($cipher === false) {
			throw new \RuntimeException('Encryption failed');
		}
		return 'v1:' . base64_encode($iv . $tag . $cipher);
	}

	public static function decrypt(?string $stored): ?string {
		if ($stored === null || $stored === '' || !str_starts_with($stored, 'v1:')) {
			return null;
		}
		$raw = base64_decode(substr($stored, 3), true);
		if ($raw === false || strlen($raw) < 29) {
			return null;
		}
		$plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', self::key(), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
		return $plain === false ? null : $plain;
	}

	/** "••••4B76" — enough to recognise a number without showing it. */
	public static function mask(?string $plain): string {
		if ($plain === null || $plain === '') {
			return '';
		}
		$visible = min(4, max(1, intdiv(strlen($plain), 3)));
		return str_repeat('•', 4) . substr($plain, -$visible);
	}

	private static function key(): string {
		return hash('sha256', 'raceworks-private-data|' . app_key(), true);
	}
}
