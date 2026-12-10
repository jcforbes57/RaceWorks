<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry;

/**
 * POST /api/telemetry: batches from the podium-tap bridge.
 *
 * There is no signed-in user. The X-Podium-Tap-Key header names the team
 * (Settings → Telemetry keys), and everything is written through a Scope for
 * that team. Status codes matter to the bridge: it re-sends on 5xx and
 * network errors, and sets a batch aside for good on 4xx, so 4xx means the
 * batch itself can never be accepted.
 */
final class TelemetryController {
	public function ingest(Request $request): Response {
		$key = BridgeRequest::key($request);
		if ($key instanceof Response) {
			return $key;
		}
		$batch = BridgeRequest::body($request);
		if ($batch instanceof Response) {
			return $batch;
		}
		try {
			$counts = (new Telemetry(new Scope(db(), $key['team_id'], null)))->ingest($batch);
		} catch (\InvalidArgumentException $e) {
			return Response::error($e->getMessage(), 400);
		}
		return Response::json(['ok' => true, 'batch_id' => $batch['batch_id'] ?? null] + $counts);
	}
}
