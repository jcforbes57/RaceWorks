<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\FieldTiming;
use RaceWorks\SpeedProfile;
use RaceWorks\TrackMap;

/**
 * The run sheet's track map: the JSON its panel polls (outline and our car's
 * GPS, src/TrackMap.php) and the pop-out page. Other cars come from Race
 * Monitor in the browser.
 */
final class TrackMapController {
	public function json(Request $request, string $id): Response {
		$plan = scope()->findOrFail('strategy_plans', $id);
		return Response::json(TrackMap::forPlan(scope(), $plan, (int) round(microtime(true) * 1000)));
	}

	/** Our car's stored GPS fixes (src/TrackMap.php fixHistory), for the lap clock to rebuild its usual sector times on a reload. */
	public function fixes(Request $request, string $id): Response {
		$plan = scope()->findOrFail('strategy_plans', $id);
		return Response::json(['fixes' => TrackMap::fixHistory(scope(), $plan, (int) round(microtime(true) * 1000))]);
	}

	/** Our car's speed round the lap from its logged laps (src/SpeedProfile.php), for the maps' moving dots; speeds null without one. */
	public function speedProfile(Request $request, string $id): Response {
		$plan = scope()->findOrFail('strategy_plans', $id);
		return Response::json(['speeds' => SpeedProfile::forPlan(scope(), $plan, (int) round(microtime(true) * 1000))]);
	}

	public function page(Request $request, string $id): string {
		$plan = scope()->findOrFail('strategy_plans', $id);
		$event = scope()->findOrFail('events', $plan['event_id']);
		$car = $plan['entry_id'] ? scope()->value('SELECT race_number FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $plan['entry_id']]) : null;
		return view('strategy/map', [
			'title' => $plan['name'] . ' · Track map',
			'nav' => 'strategy',
			'wide' => true,
			'bodyClass' => 'track-map-page',
			'head' => partial('strategy/_scripts', ['part' => 'head']),
			'plan' => $plan,
			'event' => $event,
			'car' => $car,
			// The run sheet's field-timing boot, read-only: this page never posts laps.
			'fieldTiming' => FieldTiming::boot($event, $plan, $car, 0, null),
		]);
	}
}
