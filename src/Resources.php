<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Perm;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;

/**
 * Every add/edit form in the app, defined in one place.
 *
 * ResourceController reads these definitions to build the "Add ..." and
 * "Edit ..." pages, validate them, save them through scope() and redirect.
 * To add a field to a form: add the column in a new migration, then add a
 * line to that resource's 'fields' here. No other file has to change.
 *
 * Keys in each definition:
 *   table       database table
 *   label       singular name for headings and messages
 *   perm        permission needed to add/edit/delete (see Core/Perm.php)
 *   parent      ['key' => column, 'table' => parent table] for child records
 *               (a layout belongs to a track); the parent id arrives as
 *               ?track_id=... and is checked to belong to the team
 *   fields      fn(?array $row, ?array $parent): field definitions (Core/Form.php)
 *   defaults    fn(?array $parent, Request): starting values for a new record
 *   zone        fn(?array $parent, ?array $row): time zone for datetime fields
 *   prepare     fn(array $data, ?array $row, ?array $parent, array &$errors): array
 *               last chance to adjust or reject data before saving
 *   after_save  fn(string $id, array $data, ?array $row, ?array $parent, array $extra)
 *   bulk        [action => [label, done, run, columns?, touches?, confirm?, kind?]]:
 *               what a list of these can do to several rows at once (POST
 *               /{name}/bulk, ResourceController::bulk). label: the button;
 *               done: the flash ("3 jobs marked done"); run: fn(Scope, array
 *               $row) or 'delete' (the same delete as the form's); columns:
 *               what run may change, which makes it undoable (BulkUndo keeps
 *               their values before and after); touches: fn(Scope, ids) for
 *               the rows run may change besides the chosen ones; group: the
 *               column that makes rows one family for Undo (a job's
 *               parent_id); after_undo: fn(Scope, ids) run after an Undo
 *               put rows back; confirm: ask first;
 *               kind: 'danger' for what can't be undone (a delete), which
 *               rw.css styles as such ([data-kind]).
 *   plural      the label for several, when adding "s" is wrong (people)
 *   trail       fn(?array $row, ?array $parent): [[label, path], ...] from the
 *               section down to the page the form belongs to: the form's
 *               up-link, and its last path is where Save and Cancel go (back())
 *   after_delete fn(array $row): where to go after deleting
 *   delete_check fn(array $row): ?string  reason the record can't be deleted
 *
 * Fields marked 'virtual' => true aren't columns; their values are passed to
 * after_save in $extra (e.g. a new track's first layout length).
 */
final class Resources {
	/** The URL segment a resource is served at: its 'path', else its name (the cars resource "assets" is at /garage). */
	public static function path(string $name): string {
		return self::get($name)['path'] ?? $name;
	}

	public static function names(): array {
		return array_keys(self::all());
	}

	/**
	 * The distance unit for a session form: its car's odometer unit, or for a
	 * new session the unit every car in the event shares (null if they differ).
	 */
	private static function sessionUnit(?array $row, ?array $parent): ?string {
		if ($row) {
			return \RaceWorks\Odometer::unit(scope()->find('assets', $row['asset_id']));
		}
		$units = array_unique(array_map(
			fn ($a) => \RaceWorks\Odometer::unit($a),
			$parent ? scope()->all('SELECT a.odometer_unit FROM event_entries e JOIN assets a ON a.id = e.asset_id WHERE e.team_id = :team_id AND e.event_id = :event', ['event' => $parent['id']]) : [],
		));
		return count($units) === 1 ? $units[0] : null;
	}

	/** A Red Mist event id from a pasted link (redmist.racing/event/540) or a bare number; null if neither. Matches RedMist.eventIdFrom(). */
	public static function redmistEventId(string $text): ?int {
		$text = trim($text);
		if (preg_match('#/event/(\d+)#i', $text, $m) || preg_match('/^(\d+)$/', $text, $m) || preg_match('/eventId=(\d+)/i', $text, $m)) {
			$id = (int) $m[1];
			return $id > 0 && $id <= 4294967295 ? $id : null;
		}
		return null;
	}

	/**
	 * One "race control tab" choice per event day, when the event's series
	 * has a race control sheet: blank = automatic (shows which tab that is).
	 */
	private static function raceControlTabFields(?array $row): array {
		if (!$row || !$row['series_id'] || !$row['start_date'] || !$row['end_date']) {
			return [];
		}
		$sheet = \RaceWorks\RaceControl::sheetId(scope()->value('SELECT race_control_sheet FROM series WHERE team_id = :team_id AND id = :id', ['id' => $row['series_id']]));
		if (!$sheet) {
			return [];
		}
		$tabs = \RaceWorks\RaceControl::tabs($sheet);
		$track = $row['track_id'] ? scope()->find('tracks', $row['track_id']) : null;
		$chosen = json_decode((string) ($row['race_control_tabs'] ?? ''), true) ?: [];
		// Newest year first (the sheet's own order mixes years); undated tabs after.
		$year = fn ($name) => preg_match('/\b(20\d\d)\b/', $name, $m) ? (int) $m[1] : (preg_match('/\b(\d\d)\b/', $name, $m2) ? 2000 + (int) $m2[1] : 0);
		$ordered = array_keys($tabs);
		usort($ordered, fn ($a, $b) => [$year($tabs[$b]['name']), $a] <=> [$year($tabs[$a]['name']), $b]);
		$options = [];
		foreach ($ordered as $i) {
			$options[$tabs[$i]['gid']] = trim($tabs[$i]['name']);
		}
		$fields = [];
		for ($d = strtotime($row['start_date']); $d <= strtotime($row['end_date']); $d += 86400) {
			$date = date('Y-m-d', $d);
			$auto = \RaceWorks\RaceControl::pickTab($tabs, $date, \RaceWorks\RaceControl::trackWords($track));
			$fields['rc_tab_' . date('Ymd', $d)] = ['label' => 'Race control tab, ' . date('D M j', $d), 'type' => 'select', 'virtual' => true,
				'blank' => 'Automatic: ' . ($auto ? trim($auto['name']) : 'none found'), 'options' => $options, 'value' => $chosen[$date] ?? null,
				'help' => $tabs ? null : 'Couldn\'t read the sheet\'s tabs. Check it\'s shared as "anyone with the link can view".'];
		}
		return $fields;
	}

	/** Odometer start / end on a session form, in its car's odometer unit. */
	private static function sessionOdometerFields(?array $row, ?array $parent = null): array {
		$asset = $row ? scope()->find('assets', $row['asset_id']) : null;
		$unit = $asset ? \RaceWorks\Odometer::unit($asset) : self::sessionUnit(null, $parent);
		$current = [];
		if ($row) {
			foreach (scope()->all(
				'SELECT which, odometer_km FROM odometer_readings WHERE team_id = :team_id
				 AND (session_id = :id OR plan_id IN (SELECT id FROM strategy_plans WHERE team_id = :team_id AND session_id = :id))',
				['id' => $row['id']],
			) as $r) {
				$current[$r['which']] = round((float) \RaceWorks\Core\Units::kmTo((float) $r['odometer_km'], $unit), 1);
			}
		}
		$label = $unit ? ' (' . $unit . ')' : '';
		$help = $unit ? null : "In the car's odometer unit (set on the car).";
		return [
			'odo_start' => ['label' => 'Odometer start' . $label, 'type' => 'decimal', 'virtual' => true, 'value' => $current['start'] ?? null, 'help' => $help],
			'odo_end' => ['label' => 'Odometer end' . $label, 'type' => 'decimal', 'virtual' => true, 'value' => $current['end'] ?? null,
				'help' => 'Readings are the truth for distance: off-track driving counts too.'],
		];
	}

	/** Where a form goes after Save or Cancel: the last page of its trail. */
	public static function back(array $def, ?array $row, ?array $parent): string {
		$trail = ($def['trail'])($row, $parent);
		return (string) end($trail)[1];
	}

	public static function get(string $name): array {
		$all = self::all();
		if (!isset($all[$name])) {
			throw new \RaceWorks\Core\HttpException(404);
		}
		return $all[$name] + ['name' => $name];
	}

	private static function all(): array {
		static $defs = null;
		return $defs ??= self::define();
	}

	private static function define(): array {
		$eventZone = fn (?array $parent, ?array $row = null) => Lookup::eventZone($parent);
		// Bulk actions shared by several resources: retire / put back, inactive / active.
		$today = fn () => Time::local(Time::nowUtc(), tz(), 'Y-m-d');
		$retire = fn (string $table) => [
			'retire' => ['label' => 'Retire', 'done' => 'retired', 'columns' => ['retired_on'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['retired_on' => $today()])],
			'unretire' => ['label' => 'Put back in use', 'done' => 'put back in use', 'columns' => ['retired_on'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['retired_on' => null])],
		];
		$active = fn (string $table) => [
			'inactive' => ['label' => 'Set inactive', 'done' => 'set inactive', 'columns' => ['is_active'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['is_active' => 0])],
			'active' => ['label' => 'Set active', 'done' => 'set active', 'columns' => ['is_active'],
				'run' => fn (Scope $s, array $row) => $s->update($table, $row['id'], ['is_active' => 1])],
		];
		// Ticking a job moves its sub-jobs and its heading too: all of them are
		// recorded, so Undo puts back exactly what changed.
		// After an Undo: each restored job's heading is done exactly when its
		// sub-jobs are, whatever a teammate ticked in between.
		$jobsResync = function (Scope $s, array $ids): void {
			foreach (array_unique(array_filter(array_column(BulkUndo::read($s, 'jobs', ['parent_id'], $ids), 'parent_id'))) as $parentId) {
				\RaceWorks\Jobs::syncParent($s, $parentId);
			}
		};
		$jobFamily = function (Scope $s, array $ids): array {
			$in = [];
			$params = [];
			foreach (array_values($ids) as $i => $id) {
				$in[] = ':j' . $i;
				$params['j' . $i] = $id;
			}
			$in = implode(',', $in);
			$parents = array_filter(array_column($s->all("SELECT parent_id FROM jobs WHERE team_id = :team_id AND id IN ($in)", $params), 'parent_id'));
			$family = array_column($s->all("SELECT id FROM jobs WHERE team_id = :team_id AND (id IN ($in) OR parent_id IN ($in))", $params), 'id');
			return array_values(array_unique(array_merge($family, $parents)));
		};

		// Events / {event} [/ {tab}]: the trail for anything that belongs to an event.
		$eventTrail = fn (string $tab, string $label) => function (?array $row, ?array $parent) use ($tab, $label): array {
			$id = (string) ($parent['id'] ?? $row['event_id'] ?? '');
			$trail = [['Events', '/events'], [$parent['name'] ?? 'Event', '/events/' . $id]];
			return $tab === '' ? $trail : array_merge($trail, [[$label, '/events/' . $id . '/' . $tab]]);
		};

		return [
			// ── Core ───────────────────────────────────────────────────────────
			'tracks' => require __DIR__ . '/Resources/tracks.php',
			'layouts' => require __DIR__ . '/Resources/layouts.php',
			'series' => require __DIR__ . '/Resources/series.php',
			'people' => require __DIR__ . '/Resources/people.php',
			'assets' => require __DIR__ . '/Resources/assets.php',
			'events' => require __DIR__ . '/Resources/events.php',
			'entries' => require __DIR__ . '/Resources/entries.php',
			'assignments' => require __DIR__ . '/Resources/assignments.php',
			'sessions' => require __DIR__ . '/Resources/sessions.php',

			// ── Garage ─────────────────────────────────────────────────────────
			'part-types' => [
				'table' => 'part_types',
				'label' => 'part type',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'name' => ['label' => 'Name', 'required' => true, 'max' => 60, 'placeholder' => 'Tire'],
					'category' => ['label' => 'Kind', 'type' => 'select', 'options' => ['tire' => 'Tire (inside / center / outside tread)', 'wheel' => 'Wheel (tires mount on it)', 'brake_disc' => 'Brake disc (thickness)', 'brake_pad' => 'Brake pad (thickness)', 'other' => 'Other']],
					'positions' => ['label' => 'Positions', 'required' => true, 'max' => 120, 'help' => 'Comma-separated, e.g. FL,FR,RL,RR'],
					'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Parts past this distance are flagged'],
					'min_wear_mm' => ['label' => 'Minimum tread / thickness', 'type' => 'tread', 'help' => 'Readings below this are flagged'],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn () => ['positions' => 'FL,FR,RL,RR', 'category' => 'tire', 'sort_order' => 10],
				'prepare' => function (array $data): array {
					$positions = array_filter(array_map(fn ($p) => strtoupper(trim($p)), explode(',', (string) ($data['positions'] ?? ''))));
					$data['positions'] = implode(',', array_unique($positions));
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => fn () => [['Parts', '/parts'], ['Part types', '/parts/types']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM parts WHERE team_id = :team_id AND part_type_id = :id', ['id' => $row['id']]) > 0
					? 'Parts of this type exist. Retire or delete them first.' : null,
			],

			'parts' => [
				'table' => 'parts',
				'label' => 'part',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'part_type_id' => ['label' => 'Type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
					'serial' => ['label' => 'Serial number', 'required' => true, 'max' => 60],
					'brand' => ['label' => 'Brand', 'max' => 60],
					'model' => ['label' => 'Model / compound', 'max' => 80],
					'size' => ['label' => 'Size', 'max' => 60],
					'purchased_on' => ['label' => 'Purchased', 'type' => 'date'],
					'cost' => ['label' => 'Cost', 'type' => 'decimal', 'unit' => '$'],
					'vendor' => ['label' => 'Vendor', 'max' => 80],
					'initial_km' => ['label' => 'Distance already on it', 'type' => 'distance', 'help' => 'For used parts entered part-way through their life'],
					'life_km' => ['label' => 'Expected life', 'type' => 'distance', 'help' => 'Leave blank to use the part type\'s value'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					'retired_on' => ['label' => 'Retired on', 'type' => 'date', 'help' => 'Set when the part is scrapped or sold'],
					'retired_reason' => ['label' => 'Retired because', 'max' => 255],
				],
				// The serial starts as the next in the type's series (PartNaming): 979-T24FL → 979-T25FL.
				'defaults' => fn ($parent, $request) => ['part_type_id' => $request->query('type'), 'initial_km' => 0]
					+ ($request->query('type') ? ['serial' => \RaceWorks\PartNaming::nextSerial(scope(), (string) $request->query('type'))] : []),
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$dupe = scope()->value(
						'SELECT id FROM parts WHERE team_id = :team_id AND part_type_id = :type AND serial = :serial',
						['type' => $data['part_type_id'] ?? '', 'serial' => $data['serial'] ?? ''],
					);
					if ($dupe && $dupe !== ($row['id'] ?? null)) {
						$errors['serial'] = 'A part of this type already has that serial number.';
					}
					$data['initial_km'] ??= 0;
					return $data;
				},
				'trail' => fn (?array $row) => array_merge([['Parts', '/parts']], $row ? [[$row['serial'], '/parts/' . $row['id']]] : []),
				'bulk' => $retire('parts'),
				'after_delete' => fn () => '/parts',
			],

			'sets' => [
				'table' => 'part_sets',
				'label' => 'set',
				'perm' => 'garage.edit',
				'fields' => fn () => [
					'part_type_id' => ['label' => 'Part type', 'type' => 'select', 'required' => true, 'options' => Lookup::partTypes()],
					'axle' => ['label' => 'Axle', 'type' => 'select', 'blank' => 'All four corners', 'options' => ['front' => 'Front axle (FL, FR)', 'rear' => 'Rear axle (RL, RR)'],
						'help' => 'Brake pads and discs: one set per axle. Tires and wheels: all four corners.'],
					'name' => ['label' => 'Set name', 'required' => true, 'max' => 60, 'placeholder' => 'Set 12'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
					'retired_on' => ['label' => 'Retired on', 'type' => 'date'],
				],
				// Pads and discs need an axle; other sets cover every corner.
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$category = scope()->value('SELECT category FROM part_types WHERE team_id = :team_id AND id = :id', ['id' => $data['part_type_id'] ?? '']);
					$axleType = in_array($category, \RaceWorks\Garage::AXLE_CATEGORIES, true);
					if ($axleType && empty($data['axle'])) {
						$errors['axle'] = 'Brake pads and discs come in axle sets: choose front or rear.';
					}
					if (!$axleType) {
						$data['axle'] = null;
					}
					return $data;
				},
				'trail' => fn (?array $row) => array_merge([['Parts', '/parts'], ['Sets', '/parts/sets']], $row ? [[$row['name'], '/sets/' . $row['id']]] : []),
				'bulk' => $retire('part_sets'),
				'after_delete' => fn () => '/parts/sets',
			],

			'fuel-jugs' => [
				'table' => 'fuel_jugs',
				'label' => 'fuel jug',
				'perm' => 'garage.edit',
				'fields' => fn (?array $row) => [
					'label' => ['label' => 'Jug number', 'required' => true, 'max' => 20, 'placeholder' => '1', 'help' => 'The number painted on the jug'],
					'serial' => ['label' => 'Serial number', 'max' => 60],
					'capacity_l' => ['label' => 'Size', 'type' => 'volume', 'required' => true, 'placeholder' => '8'],
					'empty_kg' => ['label' => 'Dry weight', 'type' => 'weight', 'help' => 'Weight of the empty jug. Needed to show how full it was; fuel used works without it.'],
					'sort_order' => ['label' => 'Order', 'type' => 'int', 'help' => 'Order on the weighing sheet'],
					'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
				] + ($row !== null ? ['is_active' => ['label' => 'In use', 'type' => 'checkbox', 'check_label' => 'Show on weighing sheets']] : []),
				'defaults' => fn () => ['sort_order' => ((int) scope()->value('SELECT COALESCE(MAX(sort_order), 0) FROM fuel_jugs WHERE team_id = :team_id')) + 10],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$dupe = scope()->value('SELECT id FROM fuel_jugs WHERE team_id = :team_id AND label = :label', ['label' => $data['label'] ?? '']);
					if ($dupe && $dupe !== ($row['id'] ?? null)) {
						$errors['label'] = 'Another jug already has that number.';
					}
					$data['sort_order'] ??= 0;
					return $data;
				},
				// Every run sheet in jug mode reads the jugs.
				'after_save' => function (): void {
					\RaceWorks\Plans::touchTeam(scope());
				},
				'trail' => fn () => [['Parts', '/parts'], ['Fuel jugs', '/parts/jugs']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM fuel_stop_jugs WHERE team_id = :team_id AND jug_id = :id', ['id' => $row['id']]) > 0
					? 'This jug has been weighed at a stop, so it is kept for that record. Untick "In use" to hide it.' : null,
			],

			// ── Jobs ───────────────────────────────────────────────────────────
			'job-lists' => [
				'table' => 'job_lists',
				'label' => 'job list',
				'perm' => 'jobs.edit',
				'fields' => fn () => [
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Pre-event prep'],
					'event_id' => ['label' => 'Event', 'type' => 'select', 'blank' => '—', 'options' => Lookup::upcomingEvents()],
					'asset_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets()],
					'is_template' => ['label' => 'Template', 'type' => 'checkbox', 'check_label' => 'Reusable template (copied, never checked off)'],
					'used_when' => self::usedWhenField(),
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn ($parent, $request) => [
					'event_id' => $request->query('event_id'),
					'asset_id' => $request->query('asset_id'),
					'is_template' => $request->query('template') ? 1 : 0,
				],
				'trail' => fn (?array $row) => array_merge([['Jobs', '/jobs']], $row ? [[$row['title'], '/job-lists/' . $row['id']]] : []),
				'bulk' => [
					'archive' => ['label' => 'Archive', 'done' => 'archived', 'columns' => ['archived_at'],
						'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => Time::nowUtc()])],
					'restore' => ['label' => 'Restore', 'done' => 'restored', 'columns' => ['archived_at'],
						'run' => fn (Scope $s, array $row) => $s->update('job_lists', $row['id'], ['archived_at' => null])],
				],
				'after_delete' => fn () => '/jobs',
			],

			'jobs' => [
				'table' => 'jobs',
				'label' => 'job',
				'perm' => 'jobs.edit',
				'parent' => ['key' => 'list_id', 'table' => 'job_lists'],
				'fields' => function (?array $row, ?array $parent) {
					$listId = $row['list_id'] ?? $parent['id'] ?? null;
					$hasSubs = $row && scope()->value('SELECT 1 FROM jobs WHERE team_id = :team_id AND parent_id = :id LIMIT 1', ['id' => $row['id']]);
					// Headings it could go under: top-level jobs of the same list (one level only).
					$headings = $listId && !$hasSubs ? options(scope()->all(
						'SELECT id, title FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id IS NULL AND id <> :me ORDER BY sort_order',
						['list' => $listId, 'me' => $row['id'] ?? ''],
					), 'title') : [];
					return [
						'title' => ['label' => 'Job', 'required' => true, 'max' => 200, 'wide' => true],
						'details' => ['label' => 'Details', 'type' => 'textarea', 'wide' => true],
					] + ($headings ? ['parent_id' => ['label' => 'Under', 'type' => 'select', 'blank' => '— Top level', 'options' => $headings,
						'help' => 'Make this a sub-job of another job']] : []) + [
						'assignee_person_id' => ['label' => 'Assigned to', 'type' => 'select', 'blank' => 'Anyone', 'options' => Lookup::people()],
						'status' => ['label' => 'Status', 'type' => 'select', 'options' => ['todo' => 'To do', 'doing' => 'In progress', 'done' => 'Done'],
							'help' => $hasSubs ? 'Done ticks all its sub-jobs; it ticks itself when they are all done.' : null],
						'due_date' => ['label' => 'Due', 'type' => 'date'],
					];
				},
				'defaults' => fn () => ['status' => 'todo'],
				// Sub-jobs, below the form when editing (add them the same way as on the list).
				'below' => fn (array $row) => partial('jobs/_subjobs', ['job' => $row]),
				'after_save' => function (string $id, array $data, ?array $row): void {
					$job = scope()->find('jobs', $id);
					// A heading's status carries to its sub-jobs; a sub-job's moves its heading.
					if ($row && ($row['status'] === 'done') !== ($job['status'] === 'done')) {
						\RaceWorks\Jobs::setDone(scope(), $job, $job['status'] === 'done');
					}
					foreach (array_unique(array_filter([$row['parent_id'] ?? null, $job['parent_id']])) as $parentId) {
						\RaceWorks\Jobs::syncParent(scope(), $parentId);
					}
				},
				'after_delete' => function (array $row) {
					if ($row['parent_id']) {
						\RaceWorks\Jobs::syncParent(scope(), $row['parent_id']);
					}
					return '/job-lists/' . $row['list_id'];
				},
				'prepare' => function (array $data, ?array $row): array {
					if ($row === null) {
						// New jobs go at the end of their level.
						$data['sort_order'] = 10 + (int) scope()->value(
							'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
							['list' => $data['list_id'] ?? '', 'parent' => $data['parent_id'] ?? null],
						);
					} elseif (($data['parent_id'] ?? null) !== $row['parent_id']) {
						// Moved under another heading (or back to the top): to the end there.
						$data['sort_order'] = 10 + (int) scope()->value(
							'SELECT COALESCE(MAX(sort_order), 0) FROM jobs WHERE team_id = :team_id AND list_id = :list AND parent_id <=> :parent',
							['list' => $row['list_id'], 'parent' => $data['parent_id'] ?? null],
						);
					}
					// Keep "who finished it and when" in step with the status.
					if (($data['status'] ?? '') === 'done' && ($row === null || $row['status'] !== 'done')) {
						$data['done_at'] = gmdate('Y-m-d H:i:s');
						$data['done_by'] = \RaceWorks\Core\Auth::userId();
					} elseif (($data['status'] ?? '') !== 'done') {
						$data['done_at'] = null;
						$data['done_by'] = null;
					}
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => [['Jobs', '/jobs'], [$parent['title'] ?? 'Job list', '/job-lists/' . ($parent['id'] ?? $row['list_id'] ?? '')]],
				'bulk' => [
					'done' => ['label' => 'Done', 'done' => 'marked done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
						'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, true)],
					'undone' => ['label' => 'Not done', 'done' => 'marked not done', 'columns' => ['status', 'done_at', 'done_by'], 'touches' => $jobFamily, 'group' => 'parent_id', 'after_undo' => $jobsResync,
						'run' => fn (Scope $s, array $row) => \RaceWorks\Jobs::setDone($s, $row, false)],
					'delete' => ['label' => 'Delete', 'done' => 'deleted', 'run' => 'delete', 'confirm' => true, 'kind' => 'danger'],
				],
			],

			// ── Checklist templates ────────────────────────────────────────────
			'checklist-templates' => [
				'table' => 'checklists',
				'label' => 'checklist template',
				'perm' => 'jobs.edit',
				'fields' => fn () => [
					'title' => ['label' => 'Name', 'required' => true, 'max' => 160, 'placeholder' => 'Between sessions — 718 Cayman'],
					'used_when' => self::usedWhenField(),
					'definition' => ['label' => 'Items', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 30,
						'help' => '"## Section" starts a section; then one item per line. Add options after a bar: | note: 140 Nm   | input: mm   | input: mm | fields: FA 1, FA 2   | text   | choice: Save, Discard   | link: pumpout / fuel_next / tires_next / pressures_next / pitlane (these fill in the run sheets).'],
				],
				'defaults' => fn () => ['definition' => \RaceWorks\Checklist::WORK_LIST_718],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					if (!empty($data['definition']) && \RaceWorks\Checklist::parse($data['definition']) === []) {
						$errors['definition'] = 'No items found. Put one item per line.';
					}
					$data['is_template'] = 1;
					return $data;
				},
				'trail' => fn () => [['Jobs', '/jobs'], ['Checklists', '/checklists']],
			],

			// ── Setups ─────────────────────────────────────────────────────────
			'setup-templates' => [
				'table' => 'setup_templates',
				'label' => 'setup sheet template',
				'perm' => 'setups.edit',
				'fields' => fn () => [
					'name' => ['label' => 'Name', 'required' => true, 'max' => 120, 'placeholder' => 'GT4 Clubsport sheet'],
					'conditions' => ['label' => 'Measured with', 'max' => 255, 'wide' => true, 'placeholder' => 'No fuel (tank and pot drained), ARBs disconnected, driver weight in',
						'help' => 'Shown on every setup from this sheet, and the default for new ones.'],
					'definition' => ['label' => 'Fields', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 26,
						'help' => '"## Section" starts a section. Then one field per line:  Label | unit | corners  (or axle, or leave blank for one value). Renaming a field starts a new history for it.'],
				],
				'defaults' => fn () => ['name' => 'Standard sheet', 'definition' => \RaceWorks\SetupSheet::DEFAULT_TEMPLATE],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					if (!empty($data['definition']) && \RaceWorks\SetupSheet::parse($data['definition']) === []) {
						$errors['definition'] = 'No fields found. Put one field per line, like "Camber | deg | corners".';
					}
					return $data;
				},
				'trail' => fn () => [['Setups', '/setups'], ['Templates', '/setups/templates']],
				'delete_check' => fn (array $row) => scope()->value('SELECT COUNT(*) FROM setups WHERE team_id = :team_id AND template_id = :id', ['id' => $row['id']]) > 0
					? 'Setups were recorded with this template, so it is kept for their history.' : null,
			],

			// ── Logistics ──────────────────────────────────────────────────────
			'links' => [
				'table' => 'event_links',
				'label' => 'link',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn () => [
					'label' => ['label' => 'Label', 'required' => true, 'max' => 120, 'placeholder' => 'Series Rule Book'],
					'link_text' => ['label' => 'Link text', 'max' => 160, 'placeholder' => '2026 WRL Rule Book'],
					'url' => ['label' => 'URL', 'type' => 'url', 'required' => true, 'max' => 500],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn () => ['sort_order' => 10],
				'prepare' => function (array $data): array {
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'blocks' => [
				'table' => 'text_blocks',
				'label' => 'text block',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events', 'optional' => true],
				'fields' => fn () => [
					'block_key' => ['label' => 'Section', 'type' => 'select', 'required' => true, 'options' => self::blockKeys()],
					'title' => ['label' => 'Heading', 'required' => true, 'max' => 120],
					'body' => ['label' => 'Text', 'type' => 'textarea', 'required' => true, 'wide' => true, 'rows' => 10,
						'help' => 'Blank line = new paragraph. Lines starting with "- " become bullets. **bold**'],
					'sort_order' => ['label' => 'Order', 'type' => 'int'],
				],
				'defaults' => fn ($parent, $request) => [
					'block_key' => $request->query('key') ?? 'attire',
					'title' => self::blockKeys()[$request->query('key') ?? 'attire'] ?? '',
					'sort_order' => 10,
				],
				'prepare' => function (array $data): array {
					$data['sort_order'] ??= 10;
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => $parent ? $eventTrail('logistics', 'Logistics')($row, $parent) : [['Settings', '/settings'], ['Doc text', '/settings/blocks']],
			],

			'travel' => [
				'table' => 'travel_legs',
				'label' => 'travel leg',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn () => [
					'mode' => ['label' => 'How', 'type' => 'select', 'options' => ['tow' => 'Truck & trailer', 'drive' => 'Drive', 'fly' => 'Flight', 'rental' => 'Rental car', 'shuttle' => 'Shuttle', 'other' => 'Other']],
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Stacker truck & trailer to COTA'],
					'asset_id' => ['label' => 'Vehicle', 'type' => 'select', 'blank' => '—', 'options' => Lookup::assets(['truck', 'trailer', 'other'])],
					'people_text' => ['label' => 'Who', 'max' => 255, 'placeholder' => 'Randy, Samuel'],
					'from_place' => ['label' => 'From', 'max' => 160],
					'to_place' => ['label' => 'To', 'max' => 160],
					'depart_at' => ['label' => 'Departs', 'type' => 'datetime', 'help' => 'Track local time'],
					'arrive_at' => ['label' => 'Arrives', 'type' => 'datetime'],
					'carrier' => ['label' => 'Airline / company', 'max' => 80],
					'reference' => ['label' => 'Flight / confirmation #', 'max' => 80],
					'distance_km' => ['label' => 'Distance', 'type' => 'distance'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => fn () => ['mode' => 'tow'],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'lodging' => [
				'table' => 'lodgings',
				'label' => 'lodging',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn () => [
					'kind' => ['label' => 'Type', 'type' => 'select', 'options' => ['hotel' => 'Hotel', 'rental' => 'Rental house (Airbnb, VRBO)', 'camping' => 'Camping / RV', 'other' => 'Other']],
					'name' => ['label' => 'Name', 'required' => true, 'max' => 160],
					'address' => ['label' => 'Address', 'max' => 255, 'wide' => true],
					'check_in_at' => ['label' => 'Check-in', 'type' => 'datetime'],
					'check_out_at' => ['label' => 'Check-out', 'type' => 'datetime'],
					'drive_minutes_to_track' => ['label' => 'Drive to track', 'type' => 'int', 'unit' => 'minutes'],
					'confirmation' => ['label' => 'Confirmation #', 'max' => 80],
					'url' => ['label' => 'Listing / booking URL', 'type' => 'url', 'max' => 500],
					'photo_url' => ['label' => 'Photo', 'type' => 'upload'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true, 'help' => 'Shown in the event doc, e.g. "Everyone has their own bedroom"'],
				],
				'defaults' => fn () => ['kind' => 'hotel'],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'guests' => [
				'table' => 'lodging_guests',
				'label' => 'room assignment',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'lodging_id', 'table' => 'lodgings'],
				'fields' => fn (?array $row, ?array $parent) => [
					'person_id' => ['label' => 'Person', 'type' => 'select', 'required' => true, 'blank' => 'Choose a person',
						'options' => Lookup::eventPeople($parent['event_id']) ?: Lookup::people()],
					'room' => ['label' => 'Room', 'max' => 60, 'placeholder' => 'Bedroom 2'],
				],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM lodging_guests WHERE team_id = :team_id AND lodging_id = :lodging AND person_id = :person',
						['lodging' => $parent['id'], 'person' => $data['person_id'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['person_id'] = 'That person already has a room here.';
					}
					return $data;
				},
				'trail' => fn (?array $row, ?array $parent) => $eventTrail('logistics', 'Logistics')(null, scope()->find('events', (string) ($parent['event_id'] ?? ''))),
			],

			'days' => [
				'table' => 'event_days',
				'label' => 'day',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn (?array $row, ?array $parent) => [
					'day_date' => ['label' => 'Date', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
					'title' => ['label' => 'Title', 'required' => true, 'max' => 160, 'placeholder' => 'Max Track Time, Load-in, Tech & Registration'],
				],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'schedule' => [
				'table' => 'schedule_items',
				'label' => 'schedule item',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn (?array $row, ?array $parent) => [
					'starts_at' => ['label' => 'Starts', 'type' => 'datetime', 'required' => true, 'help' => 'Track local time'],
					'ends_at' => ['label' => 'Ends', 'type' => 'datetime'],
					'title' => ['label' => 'What', 'required' => true, 'max' => 200, 'placeholder' => 'Mandatory drivers & managers meeting'],
					'location' => ['label' => 'Where', 'max' => 120, 'placeholder' => 'Suite 205'],
					'is_internal' => ['label' => 'Internal', 'type' => 'checkbox', 'check_label' => 'Team-internal (not the series schedule)'],
					'is_highlight' => ['label' => 'Highlight', 'type' => 'checkbox', 'check_label' => 'Bold in the event doc'],
					'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => 'All cars', 'options' => $parent ? Lookup::entries($parent['id']) : [],
						'help' => "For a car's own sessions when cars run in different classes or times"],
					'on_clock' => ['label' => 'Pit clock', 'type' => 'checkbox', 'check_label' => 'Count down to this on the pit clock (and to its end, if it has one)'],
					'notes' => ['label' => 'Notes', 'max' => 255, 'wide' => true],
				],
				'defaults' => fn (?array $parent) => ['on_clock' => 0, 'is_internal' => 1, 'starts_at' => Time::toUtc(($parent['start_date'] ?? date('Y-m-d')) . 'T08:00', Lookup::eventZone($parent))],
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			'meals' => [
				'table' => 'meals',
				'label' => 'meal',
				'perm' => 'logistics.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'fields' => fn (?array $row, ?array $parent) => [
					'day_date' => ['label' => 'Day', 'type' => 'select', 'required' => true, 'options' => Lookup::eventDates($parent)],
					'slot' => ['label' => 'Meal', 'type' => 'select', 'required' => true, 'options' => ['breakfast' => 'Breakfast', 'lunch' => 'Lunch', 'dinner' => 'Dinner', 'snacks' => 'Snacks']],
					'time_text' => ['label' => 'Time', 'max' => 40, 'placeholder' => '12:00 PM – 1:00 PM'],
					'description' => ['label' => 'What / where', 'max' => 255, 'placeholder' => 'Catered lunch'],
					'location' => ['label' => 'Location', 'max' => 120, 'placeholder' => 'Suite 205'],
					'is_tbd' => ['label' => 'Status', 'type' => 'checkbox', 'check_label' => 'Still to be decided (TBD)'],
				],
				'defaults' => fn (?array $parent, $request) => ['day_date' => $request->query('day'), 'slot' => $request->query('slot') ?? 'lunch'],
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$exists = scope()->value(
						'SELECT id FROM meals WHERE team_id = :team_id AND event_id = :event AND day_date = :day AND slot = :slot',
						['event' => $parent['id'], 'day' => $data['day_date'] ?? '', 'slot' => $data['slot'] ?? ''],
					);
					if ($exists && $exists !== ($row['id'] ?? null)) {
						$errors['slot'] = 'That meal already exists for this day — edit it instead.';
					}
					return $data;
				},
				'trail' => $eventTrail('logistics', 'Logistics'),
			],

			// ── Strategy ───────────────────────────────────────────────────────
			'plans' => [
				'table' => 'strategy_plans',
				'label' => 'run sheet',
				'perm' => 'strategy.edit',
				'parent' => ['key' => 'event_id', 'table' => 'events'],
				'zone' => $eventZone,
				'fields' => fn (?array $row, ?array $parent) => [
					'mode' => ['label' => 'Mode', 'type' => 'select', 'required' => true,
						'options' => ['practice' => 'Practice / testing', 'qualifying' => 'Qualifying', 'race' => 'Race'],
						'help' => 'Practice: laps and fuel burn, stops record setup changes and tire readings. Qualifying: fuel left, time left and best lap up front. Race: stints, stop windows and the forecast.'],
					'name' => ['label' => 'Name', 'required' => true, 'max' => 80, 'placeholder' => 'Race 1'],
					'entry_id' => ['label' => 'Car', 'type' => 'select', 'blank' => '—', 'options' => Lookup::entries($parent['id'])],
					'race_start_at' => ['label' => 'Start (green flag)', 'type' => 'datetime', 'help' => 'Track local time'],
					'race_length_ms' => ['label' => 'Session length', 'type' => 'duration', 'required' => true, 'hours' => true, 'placeholder' => '8:00:00'],
					'track_length_km' => ['label' => 'Track length', 'type' => 'distance', 'decimals' => 3],
					'target_lap_ms' => ['label' => 'Target lap time', 'type' => 'duration', 'placeholder' => '1:35.500',
						'help' => 'Blank = the event\'s target lap time (Edit event).'],
					'tank_capacity_l' => ['label' => 'Usable fuel capacity', 'type' => 'fuel',
						'help' => 'Blank = the car\'s (Garage → the car → Edit).'],
					'reserve_l' => ['label' => 'Reserve', 'type' => 'fuel', 'help' => 'Fuel you never plan to use'],
					'start_fuel_l' => ['label' => 'Fuel in car at start', 'type' => 'fuel', 'help' => 'Blank = full tank'],
					'transit_fuel_l' => ['label' => 'Transit + warm-up fuel', 'type' => 'fuel', 'help' => 'Out lap, grid and formation: added to the fuel plan before the laps. Practice / qualifying / sprint.'],
					'intended_laps' => ['label' => 'Intended laps', 'type' => 'int', 'help' => 'Laps you plan to run; the fuel plan works out the fuel for them. Leave blank for the most the session allows (length ÷ regular lap, rounded up).'],
					'fuel_per_lap_l' => ['label' => 'Fuel per green lap', 'type' => 'fuel', 'required' => true, 'decimals' => 3, 'help' => "At a new event this starts from the car's last fuel per distance × this track's length."],
					'fuel_per_lap_caution_l' => ['label' => 'Fuel per yellow lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green'],
					'fuel_per_lap_pace_l' => ['label' => 'Fuel per pace lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as yellow'],
					'fuel_per_lap_save_l' => ['label' => 'Fuel per fuel-save lap', 'type' => 'fuel', 'decimals' => 3, 'help' => 'Blank = same as green. Drivers can have their own rates (strategy page).'],
					'full_fill_seconds' => ['label' => 'Fuel rig: time to fill an empty tank', 'type' => 'decimal', 'unit' => 'seconds', 'help' => 'The BOP fuel time. Sets the rig\'s refuel rate and the time a stop costs' . (($parent['fueling'] ?? 'rig') === 'jugs' ? '; with jugs it still sets the stop cost.' : '.')],
				] + (($parent['fueling'] ?? 'rig') === 'jugs' ? [
					'jug_fill_l' => ['label' => 'Fuel per jug', 'type' => 'fuel', 'decimals' => 2,
						'help' => 'What a prepared jug holds, for jugs-to-full. Blank = average measured at the latest weighed stop (22 L until then).'],
				] : []) + [
					'required_stops' => ['label' => 'Required pit stops', 'type' => 'int'],
					'min_stop_ms' => ['label' => 'Minimum stop time', 'type' => 'duration', 'placeholder' => '2:30'],
					'pit_lane_ms' => ['label' => 'Pit lane time loss', 'type' => 'duration', 'placeholder' => '0:35'],
					'min_drive_ms' => ['label' => 'Minimum drive time per stint', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:40:00'],
					'max_stint_ms' => ['label' => 'Maximum stint length', 'type' => 'duration', 'hours' => true, 'placeholder' => '1:00:00'],
					'stint_rule_text' => ['label' => 'Stint rule (note)', 'max' => 80, 'placeholder' => '40–60 min'],
					'max_drive_ms' => ['label' => 'Maximum drive time per driver', 'type' => 'duration', 'hours' => true, 'placeholder' => '3:00:00',
						'help' => 'Longest one driver may stay in the car, fuel stops included (WRL: 3:00:00). Blank = no limit.'],
					'drive_warn_ms' => ['label' => 'Drive time: amber from', 'type' => 'duration', 'hours' => true, 'placeholder' => '0:30:00',
						'help' => 'Driver time turns amber this long before the maximum. Blank = 30 min'],
					'fuel_warn_l' => ['label' => 'Fuel left: yellow below', 'type' => 'fuel', 'placeholder' => '20', 'help' => 'Green above this. Blank = 20 L'],
					'fuel_danger_l' => ['label' => 'Fuel left: red from', 'type' => 'fuel', 'placeholder' => '10', 'help' => 'Shades from yellow to red between this and 0. Blank = 10 L'],
					'laps_warn' => ['label' => 'Laps to reserve: yellow below', 'type' => 'decimal', 'placeholder' => '10', 'help' => 'Blank = 10 laps'],
					'laps_danger' => ['label' => 'Laps to reserve: red from', 'type' => 'decimal', 'placeholder' => '5', 'help' => 'Blank = 5 laps'],
					'caution_lap_factor' => ['label' => 'Caution: lap time factor', 'type' => 'decimal', 'placeholder' => '1.4', 'help' => 'For the time-to-stop estimate under caution when this sheet has no yellow laps yet: a yellow lap takes this many times a green lap. Blank = 1.4'],
					'caution_fuel_factor' => ['label' => 'Caution: fuel factor', 'type' => 'decimal', 'placeholder' => '0.5', 'help' => 'A yellow lap uses this share of a green lap\'s fuel (when no yellow rate is set above). Blank = 0.5'],
					'caution_laps' => ['label' => 'Caution: laps assumed to last', 'type' => 'int', 'placeholder' => '3', 'help' => 'The time-to-stop estimate under caution assumes the caution lasts this many more laps, then green. A caution that has run longer is assumed to last 1 more. Blank = 3'],
					'tire_base_tire_c' => ['label' => 'Tires: baseline tire temp', 'type' => 'temp', 'placeholder' => '87',
						'help' => 'The tire temperature the baseline pressures are defined at. The tire pressure panel corrects the start pressure by 0.06 psi per °F away from it.'],
					'tire_base_track_c' => ['label' => 'Tires: base track temp', 'type' => 'temp', 'placeholder' => '87',
						'help' => 'Track temperature the baseline is defined at: 1 psi lower start per 20 °F hotter track.'],
					'cold_min_front_kpa' => ['label' => 'Legal min cold, front', 'type' => 'pressure'],
					'cold_min_rear_kpa' => ['label' => 'Legal min cold, rear', 'type' => 'pressure'],
					'hot_min_kpa' => ['label' => 'Legal min hot', 'type' => 'pressure'],
					'notes' => ['label' => 'Notes', 'type' => 'textarea', 'wide' => true],
				],
				'defaults' => function (?array $parent, $request = null) {
					// Mode from ?mode= (the "New run sheet" links can pass it), else race.
					$mode = $request ? (string) $request->query('mode', '') : '';
					$length = $parent['layout_id']
						? scope()->value('SELECT length_km FROM track_layouts WHERE id = :id AND team_id = :team_id', ['id' => $parent['layout_id']])
						: null;
					$entries = Lookup::entries($parent['id']);
					// Tire method settings carry over from this event's latest run sheet;
					// legal minimums otherwise come from the event's series rules.
					$prev = scope()->one(
						'SELECT tire_base_tire_c, tire_base_track_c, cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM strategy_plans
						 WHERE team_id = :team_id AND event_id = :event ORDER BY created_at DESC LIMIT 1',
						['event' => $parent['id']],
					) ?: [];
					$rules = $parent['series_id'] ? scope()->one(
						'SELECT cold_min_front_kpa, cold_min_rear_kpa, hot_min_kpa FROM series WHERE team_id = :team_id AND id = :id',
						['id' => $parent['series_id']],
					) : null;
					foreach (['cold_min_front_kpa', 'cold_min_rear_kpa', 'hot_min_kpa'] as $k) {
						if (($prev[$k] ?? null) === null && ($rules[$k] ?? null) !== null) {
							$prev[$k] = $rules[$k];
						}
					}
					// First run sheet of the event: start fuel per lap from the car's
					// most recent fuel per km elsewhere × this track's length.
					$fuelEstimate = [];
					$hasSheet = scope()->value('SELECT 1 FROM strategy_plans WHERE team_id = :team_id AND event_id = :event LIMIT 1', ['event' => $parent['id']]);
					$entryId = array_key_first($entries);
					if (!$hasSheet && $entryId && $length) {
						$assetId = scope()->value('SELECT asset_id FROM event_entries WHERE team_id = :team_id AND id = :id', ['id' => $entryId]);
						$history = $assetId ? \RaceWorks\Controllers\StrategyController::carHistory((string) $assetId) : [];
						unset($history[$parent['id']]);
						$perKm = null;
						foreach ($history as $h) {
							$perKm = $h['fuel_per_km_l'] ?? $perKm;   // in event order: the latest wins
						}
						if ($perKm) {
							$fuelEstimate['fuel_per_lap_l'] = round($perKm * (float) $length, 3);
						}
					}
					// The car's tank and the event's target lap (src/RunSheetDefaults.php).
					$basics = new \RaceWorks\RunSheetDefaults(scope());
					$fromSettings = array_filter([
						'tank_capacity_l' => $basics->tankForForm($entries),
						'target_lap_ms' => $basics->lapForEvent($parent['id']),
					], fn ($v) => $v !== null);
					return $prev + $fuelEstimate + $fromSettings + [
						'mode' => in_array($mode, ['practice', 'qualifying', 'race'], true) ? $mode : 'race',
						'entry_id' => array_key_first($entries),
						'track_length_km' => $length,
						'race_length_ms' => 7_200_000,
						'required_stops' => 0,
					];
				},
				'prepare' => function (array $data, ?array $row, ?array $parent, array &$errors): array {
					$data['reserve_l'] ??= 0;
					$data['required_stops'] ??= 0;
					// Blank tank or target lap: the car's and the event's.
					return (new \RaceWorks\RunSheetDefaults(scope()))->fill($data, (string) ($row['event_id'] ?? $parent['id'] ?? ''), $errors);
				},
				'after_save' => function (string $id, array $data, ?array $row): void {
					if ($row !== null) {
						// A person's save: a window saving after it merges against these values (Concurrency).
						scope()->update('strategy_plans', $id, \RaceWorks\Concurrency::stamp($row, \RaceWorks\Concurrency::changedPaths(array_intersect_key($row, $data), $data)), false);
						\RaceWorks\Plans::touch(scope(), $id);
						// Name, mode, start or car changed: its session follows.
						\RaceWorks\Controllers\StrategyController::syncTrackSession(scope(), scope()->find('strategy_plans', $id));
					}
				},
				'trail' => fn (?array $row, ?array $parent) => array_merge($eventTrail('strategy', 'Run sheets')($row, $parent), $row ? [[$row['name'], '/strategy/' . $row['id']]] : []),
				'after_delete' => fn (array $row) => '/events/' . $row['event_id'] . '/strategy',
			],
		];
	}

	/** Sections a text block can fill in the event doc. */
	public static function blockKeys(): array {
		return [
			'attire' => 'Attire',
			'safety' => 'Personal safety gear',
			'weather' => 'Weather',
			'travel' => 'Travel notes',
			'food' => 'Food & drinks',
			'general' => 'Other notes',
		];
	}

	/** Helpful for tests and docs: which permission a resource needs. */
	/** When a list is used (migration 058): what the dashboard shows it for. */
	public const USED_WHEN = [
		'planning' => 'Before the event (planning)',
		'track' => 'At the track (race day)',
		'post' => 'After the race',
	];

	/** The "When used" field shared by job lists and checklist templates. */
	public static function usedWhenField(): array {
		return ['label' => 'When used', 'type' => 'select', 'blank' => 'Any time (not on the dashboard)', 'options' => self::USED_WHEN,
			'help' => 'Puts the list on the dashboard at that time. Lists started from a template take its setting.'];
	}

	public static function permFor(string $name): string {
		return self::get($name)['perm'] ?? 'core.edit';
	}

	public static function permissionLabel(string $name): string {
		return Perm::DESCRIPTIONS[self::permFor($name)] ?? '';
	}

	/** Unit helper used by templates showing plan values. */
	public static function fuel(?float $litres): string {
		if ($litres === null) {
			return '';
		}
		return number_format((float) Units::litresTo($litres, fuel_unit()), 2) . ' ' . fuel_unit();
	}
}
