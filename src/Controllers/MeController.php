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
		return $this->pref($request, UserPrefs::SHEET_LAYOUT);
	}

	/** The control screen's layout (public/js/screen.js): GET it, or POST {layout}. */
	public function sheetScreen(Request $request): Response {
		return $this->pref($request, UserPrefs::SHEET_SCREEN);
	}

	/** Which Tire pressures sections are open (public/js/sheet-layout.js): GET it, or POST {layout}. */
	public function sheetFolds(Request $request): Response {
		return $this->pref($request, UserPrefs::SHEET_FOLDS);
	}

	private function pref(Request $request, string $key): Response {
		$userId = Auth::userId();
		if ($userId === null) {
			return Response::error('You\'re signed out.', 401, ['code' => 'signed_out']);
		}
		if (!$request->isPost()) {
			return Response::json(['layout' => UserPrefs::get(db(), $userId, $key)]);
		}
		if (strlen($request->body()) > UserPrefs::maxBytes($key)) {
			return Response::error('That layout is too large to keep.', 413, ['code' => 'too_large']);
		}
		$layout = $request->json()['layout'] ?? null;
		if (!is_array($layout) || !UserPrefs::set(db(), $userId, $key, $layout)) {
			return Response::error('That layout could not be read.', 422, ['code' => 'invalid']);
		}
		return Response::json(['layout' => UserPrefs::get(db(), $userId, $key)]);
	}
}
