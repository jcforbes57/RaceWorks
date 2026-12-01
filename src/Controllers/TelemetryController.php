<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry;

/**
 * POST /api/telemetry: batches from the podium-tap bridge on the pit laptop.
 *
 * There is no signed-in user. The X-Podium-Tap-Key header names the team
 * (Settings → Telemetry keys), and everything is written through a Scope for
 * that team. Status codes matter to the bridge: it re-sends on 5xx and
 * network errors, and sets a batch aside for good on 4xx, so 4xx means the
 * batch itself can never be accepted.
 */
final class TelemetryController {
	private const MAX_BODY_BYTES = 8_000_000;

	public function ingest(Request $request): Response {
		$key = Telemetry::keyFor(db(), $request->header('X-Podium-Tap-Key'));
		if ($key === null) {
			return Response::json(['error' => 'Unknown or revoked telemetry key.'], 401);
		}
		$body = $request->body();
		if (strlen($body) > self::MAX_BODY_BYTES) {
			return Response::json(['error' => 'Batch too large; send smaller batches.'], 413);
		}
		$batch = Telemetry::decodeBody($body, $request->header('Content-Encoding'));
		if ($batch === null) {
			return Response::json(['error' => 'Body is not JSON (or gzip-compressed JSON), or is over 10 MB unzipped.'], 400);
		}
		try {
			$counts = (new Telemetry(new Scope(db(), $key['team_id'], null)))->ingest($batch);
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 400);
		}
		return Response::json(['ok' => true, 'batch_id' => $batch['batch_id'] ?? null] + $counts);
	}
}
