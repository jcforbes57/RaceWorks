<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Scope;

/**
 * Several people save the same record: a three-way merge, field by field.
 *
 * A save sends the values it started from (base) beside its own (mine). For
 * each field:
 *   - mine equal to base: this person didn't change it; the stored value stays.
 *   - mine changed, stored value still base (or already equal to mine): mine is applied.
 *   - mine changed and the stored value changed to something else: a conflict.
 * A delete clashes with any change someone else made since the base, and an
 * edit clashes with someone else's delete. Any conflict refuses the whole
 * record; the browser asks the person (public/js/conflict-core.js).
 *
 * Nested documents (a run's readings, a stop's tires) are compared leaf by
 * leaf: they go through flatten() first, so cold pressures and hot pressures
 * on one run are different fields.
 */
final class Concurrency {
	/** Numbers closer than this are the same value (fields are stored to 2 or 3 decimals). */
	private const SAME_NUMBER = 0.005;

	/** Two stored or sent values are the same: numbers within SAME_NUMBER, text after trimming, blank text as null. */
	public static function same(mixed $a, mixed $b): bool {
		$a = self::norm($a);
		$b = self::norm($b);
		if ($a === null || $b === null) {
			return $a === $b;
		}
		if (is_numeric($a) && is_numeric($b)) {
			return abs((float) $a - (float) $b) < self::SAME_NUMBER;
		}
		if (is_array($a) || is_array($b)) {
			return json_encode($a) === json_encode($b);
		}
		return (string) $a === (string) $b;
	}

	private static function norm(mixed $v): mixed {
		if (is_bool($v)) {
			return $v ? 1 : 0;
		}
		if (is_string($v)) {
			$v = trim($v);
			return $v === '' ? null : $v;
		}
		return $v === [] ? null : $v;
	}

	/**
	 * A nested document as path => leaf ("start.cold.FL" => 120). Lists stay whole (one leaf).
	 *
	 * @return array<string, mixed>
	 */
	public static function flatten(mixed $doc, string $prefix = ''): array {
		if (!is_array($doc) || ($doc !== [] && array_is_list($doc))) {
			return $prefix === '' ? [] : [$prefix => $doc];
		}
		$out = [];
		foreach ($doc as $k => $v) {
			$path = $prefix === '' ? (string) $k : $prefix . '.' . $k;
			if (is_array($v) && $v !== [] && !array_is_list($v)) {
				$out += self::flatten($v, $path);
			} elseif ($v !== null && $v !== []) {
				$out[$path] = $v;
			}
		}
		return $out;
	}

	/** flatten() undone: path => leaf back to a nested document, null leaves left out. */
	public static function unflatten(array $flat): array {
		$out = [];
		foreach ($flat as $path => $v) {
			if ($v === null) {
				continue;
			}
			$node = &$out;
			foreach (explode('.', (string) $path) as $part) {
				if (!isset($node[$part]) || !is_array($node[$part])) {
					$node[$part] = [];
				}
				$node = &$node[$part];
			}
			$node = $v;
			unset($node);
		}
		return $out;
	}

	/**
	 * Merge one record's fields. $keys: the fields to decide (a field missing from $base is taken from mine,
	 * so a sender that leaves it out never clashes on it). $skip: fields another rule settles (telemetry's
	 * fills): never a conflict; a change of mine to one is passed on for that rule to judge.
	 *
	 * @param array<string, mixed> $current
	 * @param array<string, mixed> $base
	 * @param array<string, mixed> $mine
	 * @param list<string> $keys
	 * @param list<string> $skip
	 * @return array{merged: array<string, mixed>, changed: list<string>, conflicts: list<array{path: string, base: mixed, mine: mixed, theirs: mixed}>}
	 */
	public static function merge(array $current, array $base, array $mine, array $keys, array $skip = []): array {
		$merged = [];
		$changed = [];
		$conflicts = [];
		foreach ($keys as $k) {
			$c = $current[$k] ?? null;
			$m = $mine[$k] ?? null;
			if (!array_key_exists($k, $base)) {
				$merged[$k] = $m;
				$changed[] = $k;
				continue;
			}
			$b = $base[$k];
			if (self::same($m, $b)) {
				$merged[$k] = $c;
				continue;
			}
			if (!in_array($k, $skip, true) && !self::same($c, $b) && !self::same($c, $m)) {
				$conflicts[] = ['path' => $k, 'base' => $b, 'mine' => $m, 'theirs' => $c];
			}
			$merged[$k] = $m;
			$changed[] = $k;
		}
		return ['merged' => $merged, 'changed' => $changed, 'conflicts' => $conflicts];
	}

	/**
	 * The fields someone else changed since the base: what a delete would throw away.
	 *
	 * @return list<array{path: string, base: mixed, mine: mixed, theirs: mixed}>
	 */
	public static function theirChanges(array $current, array $base, array $keys): array {
		$out = [];
		foreach ($keys as $k) {
			if (array_key_exists($k, $base) && !self::same($current[$k] ?? null, $base[$k])) {
				$out[] = ['path' => $k, 'base' => $base[$k], 'mine' => null, 'theirs' => $current[$k] ?? null];
			}
		}
		return $out;
	}

	/**
	 * The conflict object a save answers with (docs/architecture.md, "Several editors"): which record, who
	 * last changed it and when, each clashing field with its label, and the record as stored now.
	 *
	 * @param array{type: string, id: string, label: string} $record
	 * @param list<array{path: string, base: mixed, mine: mixed, theirs: mixed}> $fields
	 * @param array<string, string> $labels path (or a leading part of it) => label
	 */
	public static function conflict(array $record, string $kind, array $fields, array $labels, ?array $stored, mixed $current): array {
		// Who changed the clashing field (the first one that says), else whoever saved the record last.
		$userId = $stored['edited_by'] ?? null;
		$atMs = ($stored['edited_at'] ?? null) !== null ? self::ms((string) $stored['edited_at']) : null;
		$perField = json_decode((string) ($stored['edited_fields'] ?? ''), true) ?: [];
		foreach ($fields as $f) {
			if (is_array($perField[$f['path']] ?? null)) {
				[$userId, $atMs] = $perField[$f['path']];
				break;
			}
		}
		$by = null;
		if ($userId !== null) {
			$name = db()->value('SELECT name FROM users WHERE id = :id', ['id' => $userId]);
			$by = ['user_id' => $userId, 'name' => $name !== null ? (string) $name : null];
		}
		return [
			'record' => $record,
			'rev' => (int) ($stored['edit_rev'] ?? 0),
			'by' => $by,
			'at_ms' => $atMs,
			'now_ms' => (int) round(microtime(true) * 1000),
			'kind' => $kind,
			'fields' => array_map(fn ($f) => $f + ['label' => self::label($f['path'], $labels)], $fields),
			'current' => $current,
		];
	}

	/** A path's label: the longest labelled prefix, then the rest of the path ("Cold pressure FL"). */
	public static function label(string $path, array $labels): string {
		$best = null;
		foreach (array_keys($labels) as $k) {
			if (($path === $k || str_starts_with($path, $k . '.')) && ($best === null || strlen($k) > strlen($best))) {
				$best = $k;
			}
		}
		if ($best === null) {
			return $path;
		}
		$rest = substr($path, strlen($best) + 1);
		return $labels[$best] . ($rest === '' || $rest === false ? '' : ' ' . str_replace('.', ' ', $rest));
	}

	/** Who changes a field is kept for this many fields per record (the most recent). */
	private const FIELDS_KEPT = 200;

	/**
	 * The columns a human save sets on the record it changed: edit_rev one up, who and when, and who and when
	 * for each field it changed ($paths, flattened), so a conflict names the person who changed that field.
	 */
	public static function stamp(array $stored, array $paths = []): array {
		$ms = (int) floor(microtime(true) * 1000);
		$fields = json_decode((string) ($stored['edited_fields'] ?? ''), true) ?: [];
		foreach ($paths as $p) {
			unset($fields[$p]);
			$fields[$p] = [Auth::userId(), $ms];
		}
		$fields = array_slice($fields, -self::FIELDS_KEPT, null, true);
		return [
			'edit_rev' => (int) ($stored['edit_rev'] ?? 0) + 1,
			'edited_by' => Auth::userId(),
			'edited_at' => gmdate('Y-m-d H:i:s', intdiv($ms, 1000)) . sprintf('.%03d', $ms % 1000),
			'edited_fields' => $fields ? json_encode($fields) : null,
		];
	}

	/**
	 * The fields that differ between two versions of a record (flat: column => value or path => leaf).
	 *
	 * @return list<string>
	 */
	public static function changedPaths(array $before, array $after): array {
		$out = [];
		foreach (array_unique(array_merge(array_keys($before), array_keys($after))) as $k) {
			if (!self::same($before[$k] ?? null, $after[$k] ?? null)) {
				$out[] = (string) $k;
			}
		}
		return $out;
	}

	/** The base a request sent: an object, or null for none (an older page: no merge, its values are applied). */
	public static function base(mixed $body): ?array {
		return is_array($body['base'] ?? null) ? $body['base'] : null;
	}

	public static function baseRev(mixed $body): ?int {
		return is_int($body['base_rev'] ?? null) ? $body['base_rev'] : null;
	}

	/** Lock and read one of the team's rows for a merge. */
	public static function lock(Scope $s, string $table, string $id): ?array {
		\RaceWorks\Core\Db::assertIdentifier($table);
		return $s->one("SELECT * FROM `{$table}` WHERE id = :id AND team_id = :team_id FOR UPDATE", ['id' => $id]);
	}

	private static function ms(string $dt): int {
		$t = \DateTimeImmutable::createFromFormat('Y-m-d H:i:s.v', strlen($dt) > 19 ? substr($dt . '000', 0, 23) : $dt . '.000', new \DateTimeZone('UTC'));
		return $t === false ? (int) (strtotime($dt . ' UTC') * 1000) : (int) $t->format('Uv');
	}
}
