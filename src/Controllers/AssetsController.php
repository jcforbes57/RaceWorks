<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\CarHistory;
use RaceWorks\Garage;

/** Garage: the race cars, trucks and trailers (at /garage). */
final class AssetsController {
	public function index(Request $request): string|\RaceWorks\Core\Response {
		// An old parts link (/garage?type=… was the parts list until December 2026).
		if ($request->query('type') !== null) {
			return redirect('/parts?' . http_build_query($request->allQuery()));
		}
		$assets = scope()->all(
			"SELECT a.*, o.first_name AS owner_first, o.last_name AS owner_last
			 FROM assets a LEFT JOIN people o ON o.id = a.owner_person_id
			 WHERE a.team_id = :team_id
			 ORDER BY a.is_active DESC, FIELD(a.kind, 'car', 'truck', 'trailer', 'other'), a.nickname"
		);
		$distances = Garage::make()->assetDistances(array_column($assets, 'id'));
		return view('assets/index', [
			'title' => 'Garage',
			'nav' => 'garage',
			'assets' => $assets,
			'distances' => $distances,
		]);
	}

	/** Log an odometer reading, in the unit chosen beside it (the car's odometer unit unless changed). */
	public function addReading(Request $request, string $id): \RaceWorks\Core\Response {
		$asset = scope()->findOrFail('assets', $id);
		$unit = in_array($request->str('unit'), ['km', 'mi'], true) ? $request->str('unit') : \RaceWorks\Odometer::unit($asset);
		$raw = str_replace([',', ' '], '', $request->str('odometer'));
		if (!is_numeric($raw) || (float) $raw < 0) {
			flash('Type the odometer as a number.', 'error');
			return redirect('/garage/' . $id . '#odometer');
		}
		$at = \RaceWorks\Core\Time::toUtc($request->str('read_at'), tz()) ?? \RaceWorks\Core\Time::nowUtc();
		$readingId = scope()->insert('odometer_readings', [
			'asset_id' => $id,
			'read_at' => $at,
			'odometer_km' => round((float) \RaceWorks\Core\Units::toKm((float) $raw, $unit), 3),
			'entered_value' => round((float) $raw, 3),
			'entered_unit' => $unit,
			'source' => 'manual',
			'note' => mb_substr($request->str('note'), 0, 255) ?: null,
			'created_by' => \RaceWorks\Core\Auth::userId(),
		]);
		$warn = \RaceWorks\Odometer::check(scope(), $id, $readingId);
		flash($warn ?? 'Odometer reading saved.', $warn ? 'warn' : 'ok');
		return redirect('/garage/' . $id . '#odometer');
	}

	/** A reading typed in the other unit: it was km (or miles), not what it was saved as. */
	public function retypeReading(Request $request, string $readingId): \RaceWorks\Core\Response {
		$r = scope()->findOrFail('odometer_readings', $readingId);
		$unit = $request->str('unit');
		if (!\RaceWorks\Odometer::retype(scope(), $readingId, $unit)) {
			flash('That reading is already in ' . ($unit === 'mi' ? 'miles' : 'km') . '.', 'warn');
		} else {
			$warn = \RaceWorks\Odometer::check(scope(), $r['asset_id'], $readingId);
			flash($warn ?? 'Reading corrected: typed in ' . ($unit === 'mi' ? 'miles' : 'km') . '.', $warn ? 'warn' : 'ok');
		}
		return redirect('/garage/' . $r['asset_id'] . '#odometer');
	}

	public function deleteReading(Request $request, string $readingId): \RaceWorks\Core\Response {
		$r = scope()->findOrFail('odometer_readings', $readingId);
		scope()->delete('odometer_readings', $readingId);
		flash('Reading deleted.');
		return redirect('/garage/' . $r['asset_id'] . '#odometer');
	}

	public function show(Request $request, string $id): string {
		$asset = scope()->findOrFail('assets', $id);
		$garage = Garage::make();
		$distance = $garage->assetDistances([$id])[$id];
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
		$readings = $asset['kind'] === 'car' ? scope()->all(
			'SELECT r.*, sp.name AS plan_name, s.name AS session_name, u.name AS by_name FROM odometer_readings r
			 LEFT JOIN strategy_plans sp ON sp.id = r.plan_id LEFT JOIN track_sessions s ON s.id = r.session_id LEFT JOIN users u ON u.id = r.created_by
			 WHERE r.team_id = :team_id AND r.asset_id = :asset ORDER BY r.read_at DESC LIMIT 30',
			['asset' => $id],
		) : [];
		return view('assets/show', [
			'title' => $asset['nickname'],
			'nav' => 'garage',
			'asset' => $asset,
			'distance' => $distance,
			'totalKm' => (float) $asset['base_km'] + (float) $distance['km'],
			'sessions' => $sessions,
			'types' => $types,
			'mounted' => $garage->onAsset($id),
			'people' => $people,
			'events' => $events,
			'history' => $asset['kind'] === 'car' ? CarHistory::carHistory($id) : [],
			'odometerUnit' => \RaceWorks\Odometer::unit($asset),
			'odometerReadings' => $readings,
			'odometerMisfits' => \RaceWorks\Odometer::misfits($readings),
			'latestSetup' => $asset['kind'] === 'car' ? SetupsController::latestFor($id) : null,
			'jobLists' => JobsController::openFor('asset_id', $id),
			'checklists' => $asset['kind'] === 'car' ? ChecklistsController::forAsset($id) : ['open' => [], 'done' => []],
		]);
	}
}
