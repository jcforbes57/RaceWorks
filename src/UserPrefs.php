<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Db;

/**
 * Per-login settings that follow a person across devices (user_prefs). Each
 * key has a validator that returns the canonical value to store, or null for
 * a document it won't accept; the value is never trusted as sent.
 *
 * "sheet-layout": which header boxes, panels and lap-table columns the run
 * sheet shows (public/js/sheet-layout.js owns the meaning of the names; the
 * server only checks the shape and the size).
 *
 * "sheet-folds": which Tire pressures sections this person has opened or
 * folded: {sheet id: {section: open}}, section being "start" or "stop:" and
 * the pit lap's id ("stop:first" for the first run); at most 8 sheets and 16
 * sections each (public/js/sheet-layout.js keeps the newest). A key of its own,
 * so the control screen can save it without touching the long page's layout.
 *
 * "sheet-screen": the control screen's layout, {v: 1, active, docks: {preset:
 * dockview layout}, compact} (public/js/screen-layouts.js owns the presets and
 * dockview the layout's inside; the server checks the shape, the depth and
 * the size). An optional "cards" is the Summary window's cards, the ones shown
 * in their order (ids of public/js/sheet-layout.js's BOXES; the server checks
 * only the form of each id and that none repeats). An optional "picks" is the
 * Driver report's and Stints' extra drivers and cars per event (cleanPicks).
 */
final class UserPrefs {
	public const SHEET_LAYOUT = 'sheet-layout';
	public const SHEET_SCREEN = 'sheet-screen';
	public const SHEET_FOLDS = 'sheet-folds';
	public const FOLDS_MAX_BYTES = 8192;
	public const MAX_BYTES = 4096;
	public const SCREEN_MAX_BYTES = 245760;
	private const SCREEN_VERSION = 1;
	private const SCREEN_MAX_DOCKS = 32;
	private const MAX_LAYOUTS = 20;
	private const MAX_LAYOUT_NAME = 40;
	private const FOCUS_SETS = ['near', 'class', 'field', 'list', 'none'];
	private const FOCUS_MAX_LIST = 20;
	private const FOCUS_MAX_SHEETS = 20;
	private const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
	private const SCREEN_MAX_DEPTH = 32;
	private const SCREEN_MAX_STRING = 500;
	private const PRESETS = ['focused', 'dense', 'custom'];
	private const MAPS = ['boxes', 'panels', 'columns'];
	private const FLAGS = ['timeline', 'lapClock', 'lapSectors'];
	private const MAX_ENTRIES = 64;
	private const MAX_CARDS = 16;
	private const FOLD_MAX_SHEETS = 8;
	private const FOLD_MAX_SECTIONS = 16;
	private const MAX_COLUMNS = 40;
	private const SCREEN_MAX_COLUMN_WINDOWS = 8;
	private const CARD_ID = '/^[A-Za-z][A-Za-z0-9_]{0,31}$/';
	private const PICKS_MAX_EVENTS = 20;
	private const PICKS_MAX = 12;
	private const PICK_KINDS = ['drivers' => '/^[A-Za-z0-9]{1,6}\|[^|]{1,60}$/u', 'cars' => '/^[A-Za-z0-9]{1,6}$/'];

	/** The stored value for a user, or null when none was saved (or it no longer validates). */
	public static function get(Db $db, string $userId, string $key): ?array {
		$raw = $db->value('SELECT json FROM user_prefs WHERE user_id = :u AND pref_key = :k', ['u' => $userId, 'k' => $key]);
		$doc = is_string($raw) ? json_decode($raw, true) : null;
		return is_array($doc) ? self::clean($key, $doc) : null;
	}

	/** Store a value for this user and key. False when the document is not acceptable. */
	public static function set(Db $db, string $userId, string $key, array $doc): bool {
		$clean = self::clean($key, $doc);
		if ($clean === null) {
			return false;
		}
		$json = json_encode($clean, JSON_UNESCAPED_UNICODE);
		if ($json === false || strlen($json) > self::maxBytes($key)) {
			return false;
		}
		$db->run(
			'INSERT INTO user_prefs (user_id, pref_key, json, updated_at) VALUES (:u, :k, :j, :now)
			 ON DUPLICATE KEY UPDATE json = VALUES(json), updated_at = VALUES(updated_at)',
			['u' => $userId, 'k' => $key, 'j' => $json, 'now' => gmdate('Y-m-d H:i:s')],
		);
		return true;
	}

	/** The largest document stored for a key, in bytes of JSON. */
	public static function maxBytes(string $key): int {
		return match ($key) {
			self::SHEET_SCREEN => self::SCREEN_MAX_BYTES,
			self::SHEET_FOLDS => self::FOLDS_MAX_BYTES,
			default => self::MAX_BYTES,
		};
	}

	/** The canonical form of a value for a key, or null if it isn't acceptable. */
	public static function clean(string $key, array $doc): ?array {
		return match ($key) {
			self::SHEET_LAYOUT => self::cleanLayout($doc),
			self::SHEET_SCREEN => self::cleanScreen($doc),
			self::SHEET_FOLDS => self::cleanFolds($doc),
			default => null,
		};
	}

	private static function cleanScreen(array $doc): ?array {
		if (($doc['v'] ?? null) !== self::SCREEN_VERSION || !is_string($doc['active'] ?? null) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $doc['active'])) {
			return null;
		}
		$out = ['v' => self::SCREEN_VERSION, 'active' => $doc['active'], 'compact' => false, 'docks' => []];
		if (array_key_exists('compact', $doc)) {
			if (!is_bool($doc['compact'])) {
				return null;
			}
			$out['compact'] = $doc['compact'];
		}
		if (array_key_exists('focus', $doc)) {
			$focus = self::cleanFocus($doc['focus']);
			if ($focus === null) {
				return null;
			}
			$out = ['v' => $out['v'], 'active' => $out['active'], 'compact' => $out['compact'], 'focus' => $focus, 'docks' => []];
		}
		if (array_key_exists('cards', $doc)) {
			$cards = self::cleanCardList($doc['cards']);
			if ($cards === null) {
				return null;
			}
			$out['cards'] = $cards;
		}
		if (array_key_exists('cardsSeen', $doc)) {
			$seen = self::cleanCardList($doc['cardsSeen']);
			if ($seen === null) {
				return null;
			}
			$out['cardsSeen'] = $seen;
		}
		if (array_key_exists('columns', $doc)) {
			$columns = self::cleanColumnLists($doc['columns']);
			if ($columns === null) {
				return null;
			}
			if ($columns) {
				$out['columns'] = $columns;
			}
		}
		if (array_key_exists('vs', $doc)) {
			$vs = self::cleanWindowSets($doc['vs']);
			if ($vs === null) {
				return null;
			}
			if ($vs) {
				$out['vs'] = $vs;
			}
		}
		if (array_key_exists('sized', $doc)) {
			$sized = $doc['sized'];
			if (!is_array($sized) || !array_is_list($sized) || count($sized) > self::SCREEN_MAX_DOCKS || count(array_unique($sized)) !== count($sized)) {
				return null;
			}
			foreach ($sized as $name) {
				if (!is_string($name) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $name)) {
					return null;
				}
			}
			$out['sized'] = $sized;
		}
		if (array_key_exists('layouts', $doc)) {
			$layouts = self::cleanLayouts($doc['layouts']);
			if ($layouts === null) {
				return null;
			}
			if ($layouts) {
				$out['layouts'] = $layouts;
			}
		}
		if (array_key_exists('mine', $doc)) {
			$mine = $doc['mine'];
			if (!is_array($mine) || ($mine && array_is_list($mine)) || count($mine) > self::SCREEN_MAX_DOCKS) {
				return null;
			}
			foreach ($mine as $name => $entry) {
				$kept = is_string($name) && preg_match('/^[a-z][a-z0-9-]{0,31}$/', $name) ? self::cleanArrangement($entry) : null;
				if ($kept === null) {
					return null;
				}
				$out['mine'][$name] = $kept;
			}
		}
		if (array_key_exists('built', $doc)) {
			$built = $doc['built'];
			if (!is_array($built) || ($built && array_is_list($built)) || count($built) > self::SCREEN_MAX_DOCKS) {
				return null;
			}
			foreach ($built as $name => $hash) {
				if (!is_string($name) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $name) || !is_string($hash) || !preg_match('/^[0-9a-f]{8}$/', $hash)) {
					return null;
				}
				$out['built'][$name] = $hash;
			}
		}
		if (array_key_exists('picks', $doc)) {
			$picks = self::cleanPicks($doc['picks']);
			if ($picks === null) {
				return null;
			}
			if ($picks) {
				$out['picks'] = $picks;
			}
		}
		$docks = $doc['docks'] ?? [];
		if (!is_array($docks) || count($docks) > self::SCREEN_MAX_DOCKS) {
			return null;
		}
		foreach ($docks as $name => $dock) {
			if (!is_string($name) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $name) || !is_array($dock) || !self::plainJson($dock, 0)) {
				return null;
			}
			$out['docks'][$name] = $dock;
		}
		$out['docks'] = (object) $out['docks'];
		return json_decode((string) json_encode($out), true);
	}

	/** {sheet id: {section: bool}} within the limits above, or null when it is anything else. */
	private static function cleanFolds(mixed $folds): ?array {
		if (!is_array($folds) || count($folds) > self::FOLD_MAX_SHEETS) {
			return null;
		}
		$out = [];
		foreach ($folds as $sheet => $sections) {
			if (!is_string($sheet) || !preg_match('/^' . self::UUID . '$/', $sheet) || !is_array($sections) || count($sections) > self::FOLD_MAX_SECTIONS) {
				return null;
			}
			$clean = [];
			foreach ($sections as $name => $open) {
				if (!is_string($name) || !preg_match('/^(start|stop:(first|' . self::UUID . '))$/', $name) || !is_bool($open)) {
					return null;
				}
				$clean[$name] = $open;
			}
			if ($clean !== []) {
				$out[$sheet] = (object) $clean;
			}
		}
		return json_decode((string) json_encode((object) $out), true);
	}

	/**
	 * The person's own named layouts: [{id, name, base, dock, cards?, columns?, summarySized?}]. At most 20; a name is 1 to
	 * 40 characters, one line, and unique (ignoring case); an id is "u" and a number, unique; base is the built-in preset
	 * it rebuilds from. Null when any entry is wrong.
	 */
	private static function cleanLayouts(mixed $list): ?array {
		if (!is_array($list) || !array_is_list($list) || count($list) > self::MAX_LAYOUTS) {
			return null;
		}
		$out = [];
		$ids = $names = [];
		foreach ($list as $entry) {
			if (!is_array($entry) || !is_string($entry['id'] ?? null) || !preg_match('/^u[0-9]{1,6}$/', $entry['id'])
				|| !is_string($entry['base'] ?? null) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $entry['base'])
				|| !is_string($entry['name'] ?? null) || $entry['name'] !== trim($entry['name']) || preg_match('/[\x00-\x1f]/', $entry['name'])) {
				return null;
			}
			$len = mb_strlen($entry['name']);
			$low = mb_strtolower($entry['name']);
			if ($len < 1 || $len > self::MAX_LAYOUT_NAME || isset($ids[$entry['id']]) || isset($names[$low])) {
				return null;
			}
			$kept = self::cleanArrangement($entry);
			if ($kept === null) {
				return null;
			}
			$ids[$entry['id']] = $names[$low] = true;
			$out[] = ['id' => $entry['id'], 'name' => $entry['name'], 'base' => $entry['base']] + $kept;
		}
		return $out;
	}

	/** What Save keeps of an arrangement: the dock, and optionally the cards, the hidden columns and whether the Summary was sized by hand. */
	private static function cleanArrangement(mixed $e): ?array {
		if (!is_array($e) || !is_array($e['dock'] ?? null) || !self::plainJson($e['dock'], 0)) {
			return null;
		}
		$out = ['dock' => $e['dock']];
		if (array_key_exists('cards', $e)) {
			$cards = self::cleanCardList($e['cards']);
			if ($cards === null) {
				return null;
			}
			$out['cards'] = $cards;
		}
		if (array_key_exists('columns', $e)) {
			$columns = self::cleanColumnLists($e['columns']);
			if ($columns === null) {
				return null;
			}
			if ($columns) {
				$out['columns'] = $columns;
			}
		}
		if (array_key_exists('summarySized', $e)) {
			if (!is_bool($e['summarySized'])) {
				return null;
			}
			if ($e['summarySized']) {
				$out['summarySized'] = true;
			}
		}
		return $out;
	}

	/**
	 * Per window, the lap table columns that are hidden: { window id => [column key, ...] }. At most 8 windows, 40
	 * columns each, no repeats. Empty lists are dropped (nothing hidden is the default); null when it is anything else.
	 */
	/** Each window's own comparison set: {window id: near|class|field|list|none}. At most 24 windows. */
	private static function cleanWindowSets(mixed $doc): ?array {
		if (!is_array($doc) || ($doc && array_is_list($doc)) || count($doc) > 24) {
			return null;
		}
		foreach ($doc as $window => $set) {
			if (!is_string($window) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $window) || !in_array($set, ['near', 'class', 'field', 'list', 'none'], true)) {
				return null;
			}
		}
		return $doc;
	}

	private static function cleanColumnLists(mixed $doc): ?array {
		if (!is_array($doc) || ($doc && array_is_list($doc)) || count($doc) > self::SCREEN_MAX_COLUMN_WINDOWS) {
			return null;
		}
		$out = [];
		foreach ($doc as $window => $list) {
			if (!is_string($window) || !preg_match('/^[a-z][a-z0-9-]{0,31}$/', $window) || !is_array($list) || !array_is_list($list) || count($list) > self::MAX_COLUMNS) {
				return null;
			}
			foreach ($list as $key) {
				if (!is_string($key) || !preg_match('/^[A-Za-z][A-Za-z0-9]{0,23}$/', $key)) {
					return null;
				}
			}
			if (count(array_unique($list)) !== count($list)) {
				return null;
			}
			if ($list) {
				$out[$window] = $list;
			}
		}
		return $out;
	}

	/** A list of card ids with no repeat, at most 16, or null when it is anything else. */
	private static function cleanCardList(mixed $list): ?array {
		if (!is_array($list) || !array_is_list($list) || count($list) > self::MAX_CARDS) {
			return null;
		}
		foreach ($list as $id) {
			if (!is_string($id) || !preg_match(self::CARD_ID, $id)) {
				return null;
			}
		}
		return count(array_unique($list)) === count($list) ? $list : null;
	}

	/**
	 * The screen's focus cars and comparison set (public/js/screen-focus.js):
	 * the car picked per sheet (sheet id => car number, at most the last 20
	 * sheets; a car means nothing on another sheet), the set, and the watch
	 * list. A focus saved as one { plan, car } reads as that sheet's car.
	 */
	/**
	 * The windows' extra picks (public/js/extra-picks.js): {event id: {drivers: ["car|name"], cars: ["number"]}},
	 * at most PICKS_MAX_EVENTS events and PICKS_MAX of each kind, none repeated.
	 */
	private static function cleanPicks(mixed $picks): ?array {
		if (!is_array($picks) || ($picks && array_is_list($picks)) || count($picks) > self::PICKS_MAX_EVENTS) {
			return null;
		}
		$out = [];
		foreach ($picks as $event => $kinds) {
			if (!is_string($event) || !preg_match('/^' . self::UUID . '$/', $event) || !is_array($kinds) || ($kinds && array_is_list($kinds))) {
				return null;
			}
			foreach ($kinds as $kind => $list) {
				$valid = self::PICK_KINDS[$kind] ?? null;
				if ($valid === null || !is_array($list) || !array_is_list($list) || count($list) > self::PICKS_MAX || count(array_unique($list)) !== count($list)) {
					return null;
				}
				foreach ($list as $value) {
					if (!is_string($value) || !preg_match($valid, $value)) {
						return null;
					}
				}
				if ($list) {
					$out[$event][$kind] = $list;
				}
			}
		}
		return $out;
	}

	private static function cleanFocus(mixed $focus): ?array {
		if (!is_array($focus) || !in_array($focus['set'] ?? null, self::FOCUS_SETS, true)) {
			return null;
		}
		$cars = $focus['cars'] ?? null;
		if ($cars === null) {
			$plan = $focus['plan'] ?? '';
			$car = $focus['car'] ?? '';
			if (!is_string($plan) || !preg_match('/^(' . self::UUID . ')?$/', $plan) || !is_string($car) || !preg_match('/^[A-Za-z0-9]{0,6}$/', $car)) {
				return null;
			}
			$cars = $plan !== '' && $car !== '' ? [$plan => $car] : [];
		}
		if (!is_array($cars) || ($cars !== [] && array_is_list($cars)) || count($cars) > self::FOCUS_MAX_SHEETS) {
			return null;
		}
		foreach ($cars as $plan => $car) {
			if (!is_string($plan) || !preg_match('/^' . self::UUID . '$/', $plan) || !is_string($car) || !preg_match('/^[A-Za-z0-9]{1,6}$/', $car)) {
				return null;
			}
		}
		$list = $focus['list'] ?? [];
		if (!is_array($list) || !array_is_list($list) || count($list) > self::FOCUS_MAX_LIST) {
			return null;
		}
		foreach ($list as $n) {
			if (!is_string($n) || !preg_match('/^[A-Za-z0-9]{1,6}$/', $n)) {
				return null;
			}
		}
		return ['cars' => $cars, 'set' => $focus['set'], 'list' => $list];
	}

	/** Nested arrays of scalars, no deeper than the cap, with short strings and keys. */
	private static function plainJson(array $value, int $depth): bool {
		if ($depth > self::SCREEN_MAX_DEPTH) {
			return false;
		}
		foreach ($value as $k => $v) {
			if (is_string($k) && strlen($k) > self::SCREEN_MAX_STRING) {
				return false;
			}
			if (is_array($v)) {
				if (!self::plainJson($v, $depth + 1)) {
					return false;
				}
			} elseif (is_string($v)) {
				if (strlen($v) > self::SCREEN_MAX_STRING) {
					return false;
				}
			} elseif ($v !== null && !is_bool($v) && !is_int($v) && !is_float($v)) {
				return false;
			}
		}
		return true;
	}

	private static function cleanLayout(array $doc): ?array {
		$out = [];
		if (!isset($doc['preset']) || !is_string($doc['preset']) || !in_array($doc['preset'], self::PRESETS, true)) {
			return null;
		}
		$out['preset'] = $doc['preset'];
		foreach (self::FLAGS as $flag) {
			if (array_key_exists($flag, $doc)) {
				if (!is_bool($doc[$flag])) {
					return null;
				}
				$out[$flag] = $doc[$flag];
			}
		}
		if (array_key_exists('boxOrder', $doc)) {
			$order = self::cleanCardList($doc['boxOrder']);
			if ($order === null) {
				return null;
			}
			$out['boxOrder'] = $order;
		}
		foreach (self::MAPS as $map) {
			if (!array_key_exists($map, $doc)) {
				continue;
			}
			if (!is_array($doc[$map]) || count($doc[$map]) > self::MAX_ENTRIES) {
				return null;
			}
			$clean = [];
			foreach ($doc[$map] as $name => $on) {
				if (!is_string($name) || !preg_match('/^[A-Za-z0-9_]{1,32}$/', $name) || !is_bool($on)) {
					return null;
				}
				$clean[$name] = $on;
			}
			$out[$map] = (object) $clean;
		}
		return json_decode((string) json_encode($out), true);
	}
}
