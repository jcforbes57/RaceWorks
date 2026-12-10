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
			'part-types' => require __DIR__ . '/Resources/part-types.php',
			'parts' => require __DIR__ . '/Resources/parts.php',
			'sets' => require __DIR__ . '/Resources/sets.php',
			'fuel-jugs' => require __DIR__ . '/Resources/fuel-jugs.php',

			// ── Jobs ───────────────────────────────────────────────────────────
			'job-lists' => require __DIR__ . '/Resources/job-lists.php',
			'jobs' => require __DIR__ . '/Resources/jobs.php',

			// ── Checklist templates ────────────────────────────────────────────
			'checklist-templates' => require __DIR__ . '/Resources/checklist-templates.php',

			// ── Setups ─────────────────────────────────────────────────────────
			'setup-templates' => require __DIR__ . '/Resources/setup-templates.php',

			// ── Logistics ──────────────────────────────────────────────────────
			'links' => require __DIR__ . '/Resources/links.php',
			'blocks' => require __DIR__ . '/Resources/blocks.php',
			'travel' => require __DIR__ . '/Resources/travel.php',
			'lodging' => require __DIR__ . '/Resources/lodging.php',
			'guests' => require __DIR__ . '/Resources/guests.php',
			'days' => require __DIR__ . '/Resources/days.php',
			'schedule' => require __DIR__ . '/Resources/schedule.php',
			'meals' => require __DIR__ . '/Resources/meals.php',

			// ── Strategy ───────────────────────────────────────────────────────
			'plans' => require __DIR__ . '/Resources/plans.php',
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
