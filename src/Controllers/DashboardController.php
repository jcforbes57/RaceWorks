<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Time;
use RaceWorks\Dashboard;
use RaceWorks\Garage;

/**
 * The dashboard: the event that matters now and what this person should be
 * doing about it (see Dashboard for how the phase is chosen), then the
 * wider picture on the side.
 */
final class DashboardController {
	public function index(Request $request): string {
		$s = scope();
		$now = Time::nowUtc();
		$today = Time::local($now, tz(), 'Y-m-d');
		$data = Dashboard::gather($today, $now);

		$focusId = $data['focus']['id'] ?? '';
		$upcoming = $s->all(
			"SELECT e.id, e.name, e.start_date, e.end_date, e.status, t.name AS track_name, t.short_name AS track_short
			 FROM events e LEFT JOIN tracks t ON t.id = e.track_id
			 WHERE e.team_id = :team_id AND e.end_date >= :today AND e.status <> 'cancelled' AND e.id <> :focus
			 ORDER BY e.start_date LIMIT 5",
			['today' => $today, 'focus' => $focusId],
		);

		// Parts that need a look: past/near life or worn to the limit.
		$attention = array_values(array_filter(
			Garage::make()->parts('AND p.retired_on IS NULL'),
			fn ($p) => $p['flags'] !== [],
		));

		$recent = can('core.edit') ? $s->all(
			'SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.team_id = :team_id ORDER BY a.created_at DESC LIMIT 8'
		) : [];

		return view('dashboard', $data + [
			'title' => 'Dashboard',
			'nav' => 'dashboard',
			'today' => $today,
			'upcoming' => $upcoming,
			'attention' => array_slice($attention, 0, 10),
			'recent' => $recent,
		]);
	}
}
