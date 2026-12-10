<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Telemetry;

/**
 * A request from the podium-tap bridge, read the same way by every endpoint it calls (/api/telemetry, /api/bridge,
 * /api/bridge/status, /api/timing, /api/tracks): the X-Podium-Tap-Key header names the team, and the body is JSON,
 * maybe gzip. Each answer is the value or the 4xx to send back: the bridge sets a request aside for good on a 4xx.
 */
final class BridgeRequest {
	public const MAX_BODY_BYTES = 8_000_000;

	/** The telemetry key row the header names, or the 401. */
	public static function key(Request $request): array|Response {
		$key = Telemetry::keyFor(db(), $request->header('X-Podium-Tap-Key'));
		return $key ?? Response::error('Unknown or revoked telemetry key.', 401);
	}

	/** The decoded body, or the 413 (over $maxBytes, sent or unzipped) or 400 (not JSON). */
	public static function body(Request $request, int $maxBytes = self::MAX_BODY_BYTES): array|Response {
		$raw = $request->body();
		if (strlen($raw) > $maxBytes) {
			return Response::error('Request too large; send smaller batches.', 413);
		}
		$data = Telemetry::decodeBody($raw, $request->header('Content-Encoding'));
		if ($data === null) {
			return Response::error('Body is not JSON (or gzip-compressed JSON), or is over 10 MB unzipped.', 400);
		}
		if ($maxBytes < self::MAX_BODY_BYTES && strlen((string) json_encode($data)) > $maxBytes) {
			return Response::error('Request too large; send smaller batches.', 413);
		}
		return $data;
	}
}
