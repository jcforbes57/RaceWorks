<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Time;
use RaceWorks\Garage;

final class DashboardController {
	public function index(Request $request): string {
		$s = scope();
		$today = Time::local(Time::nowUtc(), tz(), 'Y-m-d');

		$events = $s->all(
			"SELECT e.*, t.name AS track_name, t.short_name AS track_short, sr.short_name AS series_short
			 FROM events e
			 LEFT JOIN tracks t ON t.id = e.track_id
			 LEFT JOIN series sr ON sr.id = e.series_id
			 WHERE e.team_id = :team_id AND e.end_date >= :today AND e.status <> 'cancelled'
			 ORDER BY e.start_date LIMIT 6",
			['today' => $today],
		);
		$next = $events[0] ?? null;
		$openItems = $next ? EventsController::openItems($next) : [];

		$cars = $s->all("SELECT * FROM assets WHERE team_id = :team_id AND kind = 'car' AND is_active = 1 ORDER BY nickname");
		$garage = Garage::make();
		$distances = $garage->assetDistances(array_column($cars, 'id'));

		// Parts that need a look: past/near life or worn to the limit.
		$attention = array_values(array_filter(
			$garage->parts('AND p.retired_on IS NULL'),
			fn ($p) => $p['flags'] !== [],
		));

		$recent = $s->all(
			'SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
			 WHERE a.team_id = :team_id ORDER BY a.created_at DESC LIMIT 12'
		);

		return view('dashboard', [
			'title' => 'Dashboard',
			'nav' => 'dashboard',
			'events' => $events,
			'next' => $next,
			'openItems' => $openItems,
			'today' => $today,
			'cars' => $cars,
			'distances' => $distances,
			'attention' => array_slice($attention, 0, 12),
			'recent' => $recent,
		]);
	}
}
