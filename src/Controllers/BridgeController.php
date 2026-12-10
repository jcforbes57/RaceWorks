<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Bridge;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Telemetry;

/**
 * The podium-tap bridge's three endpoints (GET /api/bridge, POST
 * /api/bridge/status, POST /api/timing). Same key and status codes as
 * TelemetryController: no signed-in user, the X-Podium-Tap-Key header names
 * the team, and 4xx means the request can never be accepted.
 */
final class BridgeController {
	private const MAX_BODY_BYTES = 8_000_000;
	private const MAX_STATUS_BYTES = 256_000;

	/** The telemetry key this request authenticated with. */
	private ?string $keyId = null;

	public function follow(Request $request): Response {
		$bridge = $this->bridge($request);
		$id = trim((string) $request->query('bridge_id', ''));
		return $bridge instanceof Response ? $bridge : Response::json($bridge->follow(null, $id === '' ? null : mb_substr($id, 0, 64)));
	}

	public function status(Request $request): Response {
		return $this->withBody($request, function (Bridge $bridge, array $body) use ($request) {
			$bridge->report($body, $request->ip(), $this->keyId);
			return ['ok' => true];
		}, self::MAX_STATUS_BYTES);
	}

	public function timing(Request $request): Response {
		return $this->withBody($request, fn (Bridge $bridge, array $body) => ['ok' => true, 'batch_id' => $body['batch_id'] ?? null] + $bridge->timing($body));
	}

	/** Authenticate, read the (maybe gzip) JSON body, and answer with what $run returns. */
	private function withBody(Request $request, callable $run, int $maxBytes = self::MAX_BODY_BYTES): Response {
		$bridge = $this->bridge($request);
		if ($bridge instanceof Response) {
			return $bridge;
		}
		$body = $request->body();
		if (strlen($body) > $maxBytes) {
			return Response::json(['error' => 'Request too large; send smaller batches.'], 413);
		}
		$data = Telemetry::decodeBody($body, $request->header('Content-Encoding'));
		if ($data === null) {
			return Response::json(['error' => 'Body is not JSON (or gzip-compressed JSON), or is over 10 MB unzipped.'], 400);
		}
		if ($maxBytes < self::MAX_BODY_BYTES && strlen((string) json_encode($data)) > $maxBytes) {
			return Response::json(['error' => 'Request too large.'], 413);
		}
		try {
			return Response::json($run($bridge, $data));
		} catch (\InvalidArgumentException $e) {
			return Response::json(['error' => $e->getMessage()], 400);
		}
	}

	private function bridge(Request $request): Bridge|Response {
		$key = Telemetry::keyFor(db(), $request->header('X-Podium-Tap-Key'));
		if ($key === null) {
			return Response::json(['error' => 'Unknown or revoked telemetry key.'], 401);
		}
		$this->keyId = $key['id'];
		return new Bridge(new Scope(db(), $key['team_id'], null));
	}
}
