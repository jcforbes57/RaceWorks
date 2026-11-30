<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Garage;

/** Fleet: race cars, trucks and trailers. */
final class AssetsController {
	public function index(Request $request): string {
		$assets = scope()->all(
			"SELECT a.*, o.first_name AS owner_first, o.last_name AS owner_last
			 FROM assets a LEFT JOIN people o ON o.id = a.owner_person_id
			 WHERE a.team_id = :team_id
			 ORDER BY a.is_active DESC, FIELD(a.kind, 'car', 'truck', 'trailer', 'other'), a.nickname"
		);
		$distances = Garage::make()->assetDistances(array_column($assets, 'id'));
		return view('assets/index', [
			'title' => 'Fleet',
			'nav' => 'fleet',
			'assets' => $assets,
			'distances' => $distances,
		]);
	}

	public function show(Request $request, string $id): string {
		$asset = scope()->findOrFail('assets', $id);
		$garage = Garage::make();
		$distance = $garage->assetDistances([$id])[$id] ?? ['sessions' => 0, 'laps' => 0, 'km' => 0, 'last_run' => null];
		$sessions = scope()->all(
			'SELECT s.*, e.name AS event_name, l.name AS layout_name, t.timezone, ' . session_km_sql('s', 'l') . ' AS km
			 FROM track_sessions s
			 LEFT JOIN events e ON e.id = s.event_id
			 LEFT JOIN track_layouts l ON l.id = s.layout_id
			 LEFT JOIN tracks t ON t.id = l.track_id
			 WHERE s.team_id = :team_id AND s.asset_id = :asset ORDER BY s.starts_at DESC LIMIT 50',
			['asset' => $id],
		);
		$types = scope()->all('SELECT * FROM part_types WHERE team_id = :team_id ORDER BY sort_order, name');
		$people = [];
		foreach (['owner_person_id', 'preferred_mechanic_id', 'preferred_engineer_id'] as $key) {
			$people[$key] = $asset[$key] ? scope()->find('people', $asset[$key]) : null;
		}
		$events = scope()->all(
			'SELECT e.id, e.name, e.start_date, e.end_date, en.race_number, en.class_name FROM event_entries en
			 JOIN events e ON e.id = en.event_id WHERE en.team_id = :team_id AND en.asset_id = :asset ORDER BY e.start_date DESC',
			['asset' => $id],
		);
		return view('assets/show', [
			'title' => $asset['nickname'],
			'nav' => 'fleet',
			'asset' => $asset,
			'distance' => $distance,
			'totalKm' => (float) $asset['base_km'] + (float) $distance['km'],
			'sessions' => $sessions,
			'types' => $types,
			'mounted' => $garage->onAsset($id),
			'people' => $people,
			'events' => $events,
			'history' => $asset['kind'] === 'car' ? StrategyController::carHistory($id) : [],
			'latestSetup' => $asset['kind'] === 'car' ? SetupsController::latestFor($id) : null,
			'jobLists' => JobsController::openFor('asset_id', $id),
		]);
	}
}
