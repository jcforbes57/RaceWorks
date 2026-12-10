<?php
declare(strict_types=1);

namespace RaceWorks\Controllers;

use RaceWorks\Checklist;
use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\RunSheetTires;

/**
 * Checklists: a template (plain text, see Checklist.php) is copied into items
 * for an event, a car and usually a run sheet (the session it gets the car
 * ready for). Each check records who did it and when (checked_by, checked_at)
 * and lands in the change log through scope(). Several people can work the
 * same list on their phones; the page polls for each other's checks.
 *
 * Some items link to run sheets so nothing is typed twice:
 *   pumpout        → the previous session's fuel plan (pumped out)
 *   fuel_next      → this session's fuel installed
 *   tires_next     → this session's starting tires
 *   pressures_next → this session's actual start pressures (tire panel)
 * "Previous" is the same car's run sheet before this one.
 */
final class ChecklistsController {
	public function index(Request $request): string {
		$this->seedTemplates();
		$lists = scope()->all(
			"SELECT c.id, c.title, c.created_at, e.name AS event_name, sp.name AS plan_name, a.nickname,
				(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id) AS items,
				(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.status IS NOT NULL) AS done,
				(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.status = 'not_ok') AS not_ok
			 FROM checklists c
			 LEFT JOIN events e ON e.id = c.event_id
			 LEFT JOIN strategy_plans sp ON sp.id = c.plan_id
			 LEFT JOIN event_entries en ON en.id = c.entry_id
			 LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE c.team_id = :team_id AND c.is_template = 0 AND c.archived_at IS NULL
			 ORDER BY c.created_at DESC LIMIT 100"
		);
		return view('checklists/index', [
			'title' => 'Checklists',
			'nav' => 'jobs',
			'lists' => $lists,
			'templates' => $this->templates(),
			'plans' => $this->planOptions(),
			'planId' => $request->str('plan_id'),
		]);
	}

	/** Start a checklist from a template, for a run sheet (or just an event). */
	public function start(Request $request): Response {
		require_can('jobs.edit');
		$template = scope()->findOrFail('checklists', $request->str('template_id'));
		if (!$template['is_template']) {
			throw new HttpException(404);
		}
		$plan = $request->str('plan_id') !== '' ? scope()->findOrFail('strategy_plans', $request->str('plan_id')) : null;
		$eventId = $plan['event_id'] ?? ($request->str('event_id') ?: null);
		$items = Checklist::parse((string) $template['definition']);
		$id = scope()->transaction(function ($s) use ($template, $plan, $eventId, $items) {
			$id = $s->insert('checklists', [
				'title' => mb_substr($template['title'] . ($plan ? ' · ' . $plan['name'] : ''), 0, 160),
				'template_id' => $template['id'],
				'used_when' => $template['used_when'] ?? null,
				'event_id' => $eventId,
				'entry_id' => $plan['entry_id'] ?? null,
				'plan_id' => $plan['id'] ?? null,
				'created_by' => Auth::userId(),
			]);
			foreach ($items as $i => $item) {
				$s->insert('checklist_items', [
					'checklist_id' => $id,
					'section' => $item['section'],
					'label' => $item['label'],
					'spec' => $item['spec'] ? json_encode($item['spec'], JSON_UNESCAPED_UNICODE) : null,
					'sort_order' => $i,
				], false);
			}
			return $id;
		});
		return redirect('/checklists/' . $id);
	}

	public function show(Request $request, string $id): string {
		$list = $this->load($id);
		$plan = $list['plan_id'] ? scope()->find('strategy_plans', $list['plan_id']) : null;
		$event = $list['event_id'] ? scope()->find('events', $list['event_id']) : null;
		$entry = $list['entry_id'] ? scope()->one(
			'SELECT en.*, a.nickname FROM event_entries en JOIN assets a ON a.id = en.asset_id WHERE en.team_id = :team_id AND en.id = :id',
			['id' => $list['entry_id']],
		) : null;
		$track = $event && $event['track_id'] ? scope()->find('tracks', $event['track_id']) : null;
		return view('checklists/show', [
			'title' => $list['title'],
			'nav' => 'jobs',
			'list' => $list,
			'plan' => $plan,
			'previous' => $plan ? $this->previousPlan($plan) : null,
			'event' => $event,
			'entry' => $entry,
			'track' => $track,
			'crew' => entry_crew($list['entry_id']),
			'zone' => $event ? \RaceWorks\Lookup::eventZone($event) : tz(),
			'boot' => [
				'id' => $list['id'],
				'canCheck' => can('jobs.edit'),
				'items' => $this->items($id),
				'tires' => RunSheetTires::inventory(scope()),
				'density' => fuel_density($event),
				'units' => [
					'fuel' => fuel_unit(),
					'litresPerUnit' => fuel_unit() === 'gal' ? \RaceWorks\Core\Units::LITRES_PER_GALLON : 1,
					'weight' => weight_unit(),
					'kgPerUnit' => weight_unit() === 'lb' ? \RaceWorks\Core\Units::KG_PER_LB : 1,
					'pressure' => pressure_unit(),
					'kpaPerUnit' => \RaceWorks\Core\Units::KPA_PER[pressure_unit()] ?? 1,
				],
			],
		]);
	}

	/** Polled by open lists: everyone's checks. */
	public function state(Request $request, string $id): Response {
		$this->load($id);
		return Response::json(['items' => $this->items($id)]);
	}

	/** Check (or uncheck) one item, with its values and comment. */
	public function saveItem(Request $request, string $id, string $itemId): Response {
		require_can('jobs.edit');
		$list = $this->load($id);
		$item = scope()->findOrFail('checklist_items', $itemId);
		if ($item['checklist_id'] !== $list['id']) {
			throw new HttpException(404);
		}
		$body = $request->json();
		$spec = json_decode((string) $item['spec'], true) ?: [];
		$status = in_array($body['status'] ?? null, ['ok', 'not_ok', 'na'], true) ? $body['status'] : null;
		$value = $this->cleanValue($spec, $body['value'] ?? null);
		$data = [
			'status' => $status,
			'value_json' => $value !== null ? json_encode($value, JSON_UNESCAPED_UNICODE) : null,
			'comment' => ($c = trim(mb_substr((string) ($body['comment'] ?? ''), 0, 500))) !== '' ? $c : null,
			// Who and when: the signed-in user, every time the item changes.
			'checked_by' => Auth::userId(),
			'checked_at' => Time::nowUtc(),
		];
		scope()->update('checklist_items', $itemId, $data);
		$linked = $value !== null && isset($spec['link']) ? $this->applyLink($list, $spec['link'], $value, $itemId) : null;
		scope()->update('checklists', $list['id'], ['updated_at' => Time::nowUtc()], false);
		$fresh = array_values(array_filter($this->items($id), fn ($i) => $i['id'] === $itemId))[0];
		return Response::json(['ok' => true, 'item' => $fresh, 'linked' => $linked]);
	}

	/** A NOT OK item becomes a job on the event's checklist job list. */
	public function makeJob(Request $request, string $id, string $itemId): Response {
		require_can('jobs.edit');
		$list = $this->load($id);
		$item = scope()->findOrFail('checklist_items', $itemId);
		if ($item['checklist_id'] !== $list['id']) {
			throw new HttpException(404);
		}
		if ($item['job_id'] && scope()->find('jobs', $item['job_id'])) {
			return Response::json(['ok' => true, 'job_id' => $item['job_id']]);
		}
		$assetId = $list['entry_id'] ? scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $list['entry_id']]) : null;
		$listId = scope()->value(
			"SELECT id FROM job_lists WHERE team_id = :team_id AND is_template = 0 AND archived_at IS NULL
			 AND event_id <=> :event AND asset_id <=> :asset AND title LIKE '%checklist issues%' ORDER BY created_at DESC LIMIT 1",
			['event' => $list['event_id'], 'asset' => $assetId],
		);
		if (!$listId) {
			$eventName = $list['event_id'] ? scope()->value('SELECT name FROM events WHERE team_id = :team_id AND id = :id', ['id' => $list['event_id']]) : null;
			$listId = scope()->insert('job_lists', [
				'title' => mb_substr(($eventName ? $eventName . ' — ' : '') . 'checklist issues', 0, 160),
				'event_id' => $list['event_id'],
				'asset_id' => $assetId,
			]);
		}
		$jobId = scope()->insert('jobs', [
			'list_id' => $listId,
			'title' => mb_substr($item['label'] . ($item['comment'] ? ': ' . $item['comment'] : ''), 0, 200),
			'details' => 'From checklist "' . $list['title'] . '"' . ($item['section'] ? ', ' . $item['section'] : '') . '.',
			'sort_order' => (int) scope()->value('SELECT COALESCE(MAX(sort_order), 0) + 1 FROM jobs WHERE team_id = :team_id AND list_id = :list', ['list' => $listId]),
		]);
		scope()->update('checklist_items', $itemId, ['job_id' => $jobId], false);
		return Response::json(['ok' => true, 'job_id' => $jobId, 'list_id' => $listId]);
	}

	public function archive(Request $request, string $id): Response {
		require_can('jobs.edit');
		$list = $this->load($id);
		scope()->update('checklists', $id, ['archived_at' => $list['archived_at'] ? null : Time::nowUtc()]);
		// Archiving again restores, so Undo is the same button.
		flash($list['archived_at'] ? 'Checklist restored.' : 'Checklist archived.', 'ok', ['action' => '/checklists/' . $id . '/archive', 'fields' => []]);
		return redirect('/checklists');
	}

	// ── Helpers ─────────────────────────────────────────────────────────────

	private function load(string $id): array {
		$list = scope()->findOrFail('checklists', $id);
		if ($list['is_template']) {
			throw new HttpException(404);
		}
		return $list;
	}

	/** The car a checklist is for (its entry, or its run sheet's), or null. */
	private function listAsset(array $list, ?array $plan = null): ?array {
		$plan ??= $list['plan_id'] ? scope()->find('strategy_plans', $list['plan_id']) : null;
		$entryId = $list['entry_id'] ?: ($plan['entry_id'] ?? null);
		$assetId = $entryId ? scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entryId]) : null;
		return $assetId ? scope()->find('assets', (string) $assetId) : null;
	}

	/** Items with the checker's name, ready for the page. */
	private function items(string $listId): array {
		// An odometer item shows one number in the car's odometer unit.
		$list = scope()->find('checklists', $listId);
		$odoUnit = $list ? \RaceWorks\Odometer::unit($this->listAsset($list)) : distance_unit();
		return array_map(fn ($r) => [
			'id' => $r['id'],
			'section' => $r['section'],
			'label' => $r['label'],
			'spec' => (function ($spec) use ($odoUnit) {
				if (($spec['link'] ?? null) === 'odometer') {
					$spec['input'] = $odoUnit;
				}
				return $spec ?: (object) [];
			})(json_decode((string) $r['spec'], true) ?: []),
			'status' => $r['status'],
			'value' => $r['value_json'] ? json_decode($r['value_json'], true) : null,
			'comment' => $r['comment'],
			'by' => $r['checker'],
			'at' => $r['checked_at'] ? Time::local($r['checked_at'], tz(), 'D g:i A') : null,
			'job_id' => $r['job_id'],
		], scope()->all(
			'SELECT i.*, u.name AS checker FROM checklist_items i LEFT JOIN users u ON u.id = i.checked_by
			 WHERE i.team_id = :team_id AND i.checklist_id = :list ORDER BY i.sort_order',
			['list' => $listId],
		));
	}

	/** Keep only what the item's spec allows. Litres and kPa arrive converted. */
	private function cleanValue(array $spec, mixed $v): ?array {
		if (!is_array($v)) {
			return null;
		}
		$num = fn ($x, float $max = 100000) => is_numeric($x) && abs((float) $x) <= $max ? round((float) $x, 3) : null;
		$out = [];
		$link = $spec['link'] ?? null;
		if ($link === 'odometer') {
			$out['n'] = $num($v['n'] ?? null, 10000000);
		} elseif (in_array($link, ['pumpout', 'fuel_next'], true)) {
			$out['l'] = $num($v['l'] ?? null, 500);
		} elseif (in_array($link, ['tires_next', 'pitlane', 'pressures_next'], true)) {
			if ($link !== 'pressures_next' && is_string($v['set_id'] ?? null)) {
				$out['set_id'] = scope()->value('SELECT id FROM part_sets WHERE team_id = :team_id AND id = :id', ['id' => $v['set_id']]) ?: null;
			}
			if ($link !== 'tires_next') {
				foreach ((array) ($v['kpa'] ?? []) as $pos => $p) {
					if (($p = $num($p, 1000)) !== null) {
						$out['kpa'][strtoupper((string) $pos)] = $p;
					}
				}
			}
		} elseif (!empty($spec['fields'])) {
			foreach ($spec['fields'] as $name) {
				if (($x = $num($v['f'][$name] ?? null)) !== null) {
					$out['f'][$name] = $x;
				}
			}
		} elseif (!empty($spec['input'])) {
			$out['n'] = $num($v['n'] ?? null);
		} elseif (!empty($spec['text'])) {
			$t = trim(mb_substr((string) ($v['t'] ?? ''), 0, 4000));
			$out['t'] = $t !== '' ? $t : null;
		} elseif (!empty($spec['choice'])) {
			$out['c'] = in_array($v['c'] ?? null, $spec['choice'], true) ? $v['c'] : null;
		}
		$out = array_filter($out, fn ($x) => $x !== null && $x !== []);
		return $out ?: null;
	}

	/** Set run sheet fields as a person's save does: under the plan row lock, stamped with who changed them. */
	private function setPlanFields(string $planId, array $data): void {
		scope()->transaction(function () use ($planId, $data) {
			$row = \RaceWorks\Concurrency::lock(scope(), 'strategy_plans', $planId);
			scope()->update('strategy_plans', $planId, $data);
			scope()->update('strategy_plans', $planId, \RaceWorks\Concurrency::stamp($row ?? [], array_keys($data)), false);
		});
	}

	/**
	 * Write a linked value into the run sheet it belongs to. Returns a note
	 * for the page ("Saved to FP1's fuel plan"), or null when there's no run
	 * sheet to write to.
	 */
	private function applyLink(array $list, string $link, array $value, string $itemId): ?string {
		$plan = $list['plan_id'] ? scope()->find('strategy_plans', $list['plan_id']) : null;
		switch ($link) {
			case 'pumpout':
				$prev = $plan ? $this->previousPlan($plan) : null;
				if (!$prev || !isset($value['l'])) {
					return null;
				}
				$this->setPlanFields($prev['id'], ['pumpout_l' => $value['l']]);
				$this->bump($prev['id']);
				return 'Saved to ' . $prev['name'] . "'s fuel plan (pumped out).";
			case 'fuel_next':
				if (!$plan || !isset($value['l'])) {
					return null;
				}
				$this->setPlanFields($plan['id'], ['start_fuel_l' => $value['l']]);
				$this->bump($plan['id']);
				return 'Saved to ' . $plan['name'] . "'s fuel plan (installed).";
			case 'tires_next':
				if (!$plan || empty($value['set_id'])) {
					return null;
				}
				$set = array_values(array_filter(RunSheetTires::inventory(scope())['sets'], fn ($x) => $x['id'] === $value['set_id']))[0] ?? null;
				if (!$set) {
					return null;
				}
				$this->setPlanFields($plan['id'], ['start_tires' => json_encode(['set_id' => $set['id'], 'tires' => $set['tires']])]);
				RunSheetTires::rebuild(scope(), $plan['id']);
				RunSheetTires::syncInstalled(scope(), $plan['id']);
				$this->bump($plan['id']);
				return $set['name'] . ' set as ' . $plan['name'] . "'s starting tires.";
			case 'pressures_next':
				if (!$plan || empty($value['kpa'])) {
					return null;
				}
				// Under the plan row lock the run sheet's own run saves take, and stamped as theirs are.
				scope()->transaction(function () use ($plan, $value) {
					\RaceWorks\Concurrency::lock(scope(), 'strategy_plans', $plan['id']);
					$run = scope()->one('SELECT * FROM strategy_runs WHERE team_id = :team_id AND plan_id = :plan AND after_lap_id IS NULL FOR UPDATE', ['plan' => $plan['id']]);
					$data = $run ? (json_decode($run['data'], true) ?: []) : [];
					$paths = [];
					foreach ($value['kpa'] as $pos => $kpa) {
						$data['start']['cold'][$pos] = $kpa;
						$paths[] = 'start.cold.' . $pos;
					}
					$json = json_encode($data, JSON_UNESCAPED_UNICODE);
					if ($run) {
						scope()->update('strategy_runs', $run['id'], ['data' => $json]);
						scope()->update('strategy_runs', $run['id'], \RaceWorks\Concurrency::stamp($run, $paths), false);
					} else {
						scope()->insert('strategy_runs', ['plan_id' => $plan['id'], 'after_lap_id' => null, 'data' => $json] + \RaceWorks\Concurrency::stamp([], $paths));
					}
				});
				$this->bump($plan['id']);
				return 'Saved as ' . $plan['name'] . "'s actual start pressures.";
			case 'pads':
				return $this->savePadWear($list, $plan, $value['f'] ?? [], $itemId);
			case 'odometer':
				$asset = $this->listAsset($list, $plan);
				if (!$asset || !isset($value['n'])) {
					return null;
				}
				$unit = \RaceWorks\Odometer::unit($asset);
				$warn = \RaceWorks\Odometer::save(scope(), $asset['id'], Time::nowUtc(), (float) Units::toKm((float) $value['n'], $unit),
					['checklist_item_id' => $itemId], 'checklist', mb_substr('Checklist: ' . $list['title'], 0, 255), [(float) $value['n'], $unit]);
				return $warn ?? 'Saved as ' . $asset['nickname'] . "'s odometer.";
		}
		return null;
	}

	/**
	 * The 8 pad fields, read across each axle from left to right as the crew
	 * stands at the car: FA 1 is the LF outer pad, FA 2 LF inner, FA 3 RF
	 * inner, FA 4 RF outer, and the same for RA on the rear.
	 */
	public const PAD_FIELDS = [
		'FA 1' => ['FL', 'outside_mm'], 'FA 2' => ['FL', 'inside_mm'], 'FA 3' => ['FR', 'inside_mm'], 'FA 4' => ['FR', 'outside_mm'],
		'RA 1' => ['RL', 'outside_mm'], 'RA 2' => ['RL', 'inside_mm'], 'RA 3' => ['RR', 'inside_mm'], 'RA 4' => ['RR', 'outside_mm'],
	];

	/**
	 * Pad thicknesses → one wear reading per corner on the pads fitted to the
	 * car (inner pad in inside_mm, outer in outside_mm). Readings belong to the
	 * session the pads just ran: the previous run sheet's session. Saving the
	 * item again updates the same readings.
	 */
	private function savePadWear(array $list, ?array $plan, array $fields, string $itemId): ?string {
		$entryId = $list['entry_id'] ?: ($plan['entry_id'] ?? null);
		$assetId = $entryId ? scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entryId]) : null;
		if (!$assetId) {
			return null;
		}
		$byCorner = self::padsByCorner($fields);
		if (!$byCorner) {
			return null;
		}
		$pads = [];
		foreach (scope()->all(
			"SELECT i.position, i.part_id FROM installations i JOIN parts p ON p.id = i.part_id JOIN part_types pt ON pt.id = p.part_type_id
			 WHERE i.team_id = :team_id AND i.asset_id = :asset AND i.removed_at IS NULL AND pt.category = 'brake_pad'",
			['asset' => $assetId],
		) as $row) {
			$pads[$row['position']] = $row['part_id'];
		}
		$prev = $plan ? $this->previousPlan($plan) : null;
		$sessionId = $prev && $prev['session_id'] && scope()->find('track_sessions', $prev['session_id']) ? $prev['session_id'] : null;
		$saved = [];
		$missing = [];
		foreach ($byCorner as $pos => $mm) {
			if (!isset($pads[$pos])) {
				$missing[] = $pos;
				continue;
			}
			$data = $mm + [
				'measured_at' => Time::nowUtc(),
				'session_id' => $sessionId,
				'notes' => mb_substr('Checklist: ' . $list['title'], 0, 255),
				'created_by' => Auth::userId(),
			];
			$existing = scope()->value(
				'SELECT id FROM wear_readings WHERE team_id = :team_id AND checklist_item_id = :item AND part_id = :part',
				['item' => $itemId, 'part' => $pads[$pos]],
			);
			if ($existing) {
				scope()->update('wear_readings', $existing, $data);
			} else {
				scope()->insert('wear_readings', $data + ['part_id' => $pads[$pos], 'checklist_item_id' => $itemId]);
			}
			$saved[] = $pos;
		}
		$note = $saved ? 'Pad wear saved to the garage for ' . implode(', ', $saved) . ($prev ? ' (after ' . $prev['name'] . ')' : '') . '.' : '';
		if ($missing) {
			$note .= ($note ? ' ' : '') . 'No pads fitted at ' . implode(', ', $missing) . ' in the garage, so not saved there.';
		}
		return $note;
	}

	/**
	 * {"FA 1": 14, "FA 2": 13.5, …} → ["FL" => ["inside_mm" => 13.5, "outside_mm" => 14, "center_mm" => null], …].
	 * A corner with neither pad entered is left out.
	 */
	public static function padsByCorner(array $fields): array {
		$out = [];
		foreach (self::PAD_FIELDS as $name => [$pos, $col]) {
			if (isset($fields[$name]) && is_numeric($fields[$name])) {
				$out[$pos] ??= ['inside_mm' => null, 'center_mm' => null, 'outside_mm' => null];
				$out[$pos][$col] = round((float) $fields[$name], 2);
			}
		}
		return $out;
	}

	/** Open run sheets pick up the change on their next poll. */
	private function bump(string $planId): void {
		\RaceWorks\Plans::touch(scope(), $planId);
	}

	/** The same car's run sheet before this one (by start time, else when made). */
	private function previousPlan(array $plan): ?array {
		if (!$plan['entry_id']) {
			return null;
		}
		return scope()->one(
			'SELECT * FROM strategy_plans WHERE team_id = :team_id AND entry_id = :entry AND id <> :id
			 AND COALESCE(race_start_at, created_at) < COALESCE(:start, :created)
			 ORDER BY COALESCE(race_start_at, created_at) DESC LIMIT 1',
			['entry' => $plan['entry_id'], 'id' => $plan['id'], 'start' => $plan['race_start_at'], 'created' => $plan['created_at']],
		);
	}

	/**
	 * A car's checklists, for its Garage page: the ones under way (newest first), then the latest $completed that are
	 * finished (every item answered, newest first). A checklist is the car's through its event entry, which Start
	 * takes from the run sheet. One archived before it was finished was given up, so it isn't listed.
	 *
	 * @return array{open: array[], done: array[]} rows: id, title, event_name, plan_name, items, done, not_ok, finished_at
	 */
	public static function forAsset(string $assetId, int $completed = 10): array {
		$rows = scope()->all(
			"SELECT * FROM (
				SELECT c.id, c.title, c.created_at, c.archived_at, e.name AS event_name, sp.name AS plan_name,
					(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id) AS items,
					(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.status IS NOT NULL) AS done,
					(SELECT COUNT(*) FROM checklist_items i WHERE i.checklist_id = c.id AND i.status = 'not_ok') AS not_ok,
					(SELECT MAX(i.checked_at) FROM checklist_items i WHERE i.checklist_id = c.id) AS finished_at
				 FROM checklists c
				 JOIN event_entries en ON en.id = c.entry_id
				 LEFT JOIN events e ON e.id = c.event_id
				 LEFT JOIN strategy_plans sp ON sp.id = c.plan_id
				 WHERE c.team_id = :team_id AND c.is_template = 0 AND en.asset_id = :asset
			 ) x
			 ORDER BY x.created_at DESC",
			['asset' => $assetId],
		);
		$open = $done = [];
		foreach ($rows as $r) {
			$finished = (int) $r['items'] > 0 && (int) $r['done'] >= (int) $r['items'];
			if ($finished) {
				$done[] = $r;
			} elseif ($r['archived_at'] === null) {
				$open[] = $r;
			}
		}
		usort($done, fn ($a, $b) => strcmp((string) $b['finished_at'], (string) $a['finished_at']));
		return ['open' => $open, 'done' => array_slice($done, 0, $completed)];
	}

	private function templates(): array {
		return scope()->all('SELECT id, title, definition, updated_at FROM checklists WHERE team_id = :team_id AND is_template = 1 ORDER BY title');
	}

	/** Run sheets of current and upcoming events, for "start a checklist for". */
	private function planOptions(): array {
		$out = [];
		foreach (scope()->all(
			"SELECT sp.id, sp.name, e.name AS event_name, a.nickname FROM strategy_plans sp
			 JOIN events e ON e.id = sp.event_id
			 LEFT JOIN event_entries en ON en.id = sp.entry_id LEFT JOIN assets a ON a.id = en.asset_id
			 WHERE sp.team_id = :team_id AND e.end_date >= :since
			 ORDER BY e.start_date, COALESCE(sp.race_start_at, sp.created_at)",
			['since' => date('Y-m-d', strtotime('-7 days'))],
		) as $p) {
			$out[$p['id']] = $p['event_name'] . ' · ' . $p['name'] . ($p['nickname'] ? ' (' . $p['nickname'] . ')' : '');
		}
		return $out;
	}

	/** First visit: give the team the two starting templates. */
	private function seedTemplates(): void {
		if ((int) scope()->value('SELECT COUNT(*) FROM checklists WHERE team_id = :team_id AND is_template = 1') > 0) {
			return;
		}
		scope()->insert('checklists', ['title' => 'Between sessions — 718 Cayman', 'is_template' => 1, 'definition' => Checklist::WORK_LIST_718]);
		scope()->insert('checklists', ['title' => 'Pre-running — Porsche', 'is_template' => 1, 'definition' => Checklist::PRE_RUNNING]);
	}
}
