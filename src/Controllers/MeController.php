<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\UserPrefs;

/**
 * The signed-in person's own settings, kept per login (not per team) so they
 * follow the person to every device. Personal, so no run-sheet editor lock.
 */
final class MeController {
	/** GET /me/prefs/sheet-layout → {"layout": {...} | null}; POST {"layout": {...}} saves it. */
	public function sheetLayout(Request $request): Response {
		$userId = Auth::userId();
		if ($userId === null) {
			return Response::json(['error' => 'sign in'], 401);
		}
		if (!$request->isPost()) {
			return Response::json(['layout' => UserPrefs::get(db(), $userId, UserPrefs::SHEET_LAYOUT)]);
		}
		if (strlen($request->body()) > UserPrefs::MAX_BYTES) {
			return Response::json(['error' => 'too_large'], 413);
		}
		$layout = $request->json()['layout'] ?? null;
		if (!is_array($layout) || !UserPrefs::set(db(), $userId, UserPrefs::SHEET_LAYOUT, $layout)) {
			return Response::json(['error' => 'invalid'], 422);
		}
		return Response::json(['layout' => UserPrefs::get(db(), $userId, UserPrefs::SHEET_LAYOUT)]);
	}
}
