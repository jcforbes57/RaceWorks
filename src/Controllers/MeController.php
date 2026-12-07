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

	/** The explanations this person has open (public/js/rw-help.js): GET it, or POST {layout}. */
	public function sheetHelp(Request $request): Response {
		return $this->pref($request, UserPrefs::SHEET_HELP);
	}

	private function pref(Request $request, string $key): Response {
		$userId = Auth::userId();
		if ($userId === null) {
			return Response::json(['error' => 'sign in'], 401);
		}
		if (!$request->isPost()) {
			return Response::json(['layout' => UserPrefs::get(db(), $userId, $key)]);
		}
		if (strlen($request->body()) > UserPrefs::maxBytes($key)) {
			return Response::json(['error' => 'too_large'], 413);
		}
		$layout = $request->json()['layout'] ?? null;
		if (!is_array($layout) || !UserPrefs::set(db(), $userId, $key, $layout)) {
			return Response::json(['error' => 'invalid'], 422);
		}
		return Response::json(['layout' => UserPrefs::get(db(), $userId, $key)]);
	}
}
