<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Token;
use RaceWorks\Uploads;

/**
 * /f/{token}: an uploaded logo, map, photo or rule book.
 *
 * No sign-in, so the shared team doc and the pit clock TV can show logos:
 * the 32-character random token is the key. A file never changes under its
 * token (a new upload gets a new one), so browsers may cache it for a year.
 */
final class FilesController {
	public function show(Request $request, string $token): Response {
		if (!Token::valid($token)) {
			throw new HttpException(404);
		}
		$f = db()->one('SELECT team_id, token, mime, ext, original_name FROM uploads WHERE token = :t', ['t' => $token]);
		$path = $f ? Uploads::dir($f['team_id']) . '/' . $f['token'] . '.' . $f['ext'] : null;
		if (!$f || !is_file($path)) {
			throw new HttpException(404, 'That file is gone.');
		}
		$headers = [
			'Content-Type' => $f['mime'],
			'X-Content-Type-Options' => 'nosniff',
			'Cache-Control' => 'public, max-age=31536000, immutable',
			'Content-Disposition' => 'inline; filename="' . str_replace(['"', "\r", "\n"], '', $f['original_name']) . '"',
		];
		if ($f['mime'] === 'image/svg+xml') {
			// An SVG can carry script: opened on its own, it runs with none.
			$headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
		}
		return new Response((string) file_get_contents($path), 200, $headers);
	}
}
