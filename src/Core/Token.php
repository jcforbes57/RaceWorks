<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * The unguessable tokens in share links (event docs, clocks, live pages) and uploaded files' addresses:
 * 32 lowercase hex characters from 16 random bytes.
 */
final class Token {
	public static function mint(): string {
		return bin2hex(random_bytes(16));
	}

	/** Whether a string from a URL can be a token; anything else is a 404 before any lookup. */
	public static function valid(string $token): bool {
		return preg_match('/^[a-f0-9]{32}$/', $token) === 1;
	}
}
