<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\Scope;

/**
 * Notes typed on laps that have no row yet, kept in lap_notes_planned by plan
 * and seq. Every path that creates a strategy_laps row (the lap form, telemetry,
 * official timing, and the blank rows either leaves for missed laps) goes
 * through insertLap(), which folds the lap's planned note into the new row.
 *
 * A note belongs to the lap number. Deleting a lap, or a row appearing at a
 * seq before it, never moves a note to another number.
 */
final class PlannedNotes {
	/** A lap's notes (strategy_laps.notes): room for several typed pieces. */
	public const MAX = 1000;
	/** One piece of text a person types (the lap form, a note editor, lap_notes_planned.note). */
	public const TYPED_MAX = 255;
	private const JOIN = ' · ';

	/** [seq => note] for a plan. */
	public static function forPlan(Scope $s, string $planId): array {
		$out = [];
		foreach ($s->all('SELECT seq, note FROM lap_notes_planned WHERE plan_id = :plan AND team_id = :team_id ORDER BY seq', ['plan' => $planId]) as $r) {
			$out[(int) $r['seq']] = $r['note'];
		}
		return $out;
	}

	/**
	 * Set the note for a seq, or clear it with null/blank. Returns 'planned' when
	 * it is kept as a planned note, 'row' when the lap's row appeared first and
	 * the text was appended to that row's notes instead. $replaces: planned
	 * text already folded into the row that this note takes the place of (a
	 * note still being typed when its lap's row arrived); it is taken out of
	 * the row's notes first, whatever else they hold now. $hasBase / $base: the
	 * planned note this page started from; a note someone else changed since
	 * to different text throws ConflictException, and the same text is a no-op.
	 *
	 * The plan row is locked first, as storeLaps and the fills do, so a note
	 * saved as a row is created lands on the row or is folded into it, never
	 * orphaned under a seq that already has one.
	 */
	public static function set(Scope $s, string $planId, int $seq, ?string $note, ?string $replaces = null, bool $hasBase = false, ?string $base = null): string {
		$note = mb_substr(self::trim((string) $note), 0, self::TYPED_MAX);
		$replaces = self::trim((string) $replaces);
		return $s->transaction(function () use ($s, $planId, $seq, $note, $replaces, $hasBase, $base) {
			$s->one('SELECT id FROM strategy_plans WHERE id = :id AND team_id = :team_id FOR UPDATE', ['id' => $planId]);
			$lap = $s->one('SELECT id, notes, edit_rev, edited_fields FROM strategy_laps WHERE plan_id = :plan AND team_id = :team_id AND seq = :seq AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1', ['plan' => $planId, 'seq' => $seq]);
			if ($lap !== null) {
				$notes = $replaces !== '' ? self::withoutPlanned($lap['notes'], $replaces) : $lap['notes'];
				if ($note !== '') {
					$notes = self::appendTyped($notes, $note);
				}
				if ($notes !== $lap['notes']) {
					// A person's change to the row: stamped, so it counts in the next merge of this lap.
					$s->update('strategy_laps', $lap['id'], ['notes' => $notes === '' ? null : $notes]);
					$s->update('strategy_laps', $lap['id'], Concurrency::stamp($lap, ['notes']), false);
				}
				return 'row';
			}
			$row = $s->one('SELECT * FROM lap_notes_planned WHERE plan_id = :plan AND seq = :seq AND team_id = :team_id FOR UPDATE', ['plan' => $planId, 'seq' => $seq]);
			// Someone else changed this lap's note since this person's copy (base): ask, don't overwrite.
			$merge = $hasBase ? Concurrency::merge(['note' => $row['note'] ?? null], ['note' => $base], ['note' => $note], ['note']) : null;
			if ($merge !== null && $merge['conflicts']) {
				throw new ConflictException([Concurrency::conflict(['type' => 'planned_note', 'id' => (string) $seq, 'label' => 'Lap ' . $seq], 'edit',
					$merge['conflicts'], ['note' => 'Note'], $row === null ? null : ['edited_by' => $row['edited_by'] ?? $row['updated_by']] + $row, ['seq' => $seq, 'note' => $row['note'] ?? null])]);
			}
			if ($merge !== null && !$merge['changed']) {
				return 'planned';
			}
			$stamp = Concurrency::stamp($row ?? [], ['note']);
			if ($note === '') {
				if ($row !== null) {
					$s->delete('lap_notes_planned', $row['id']);
				}
			} elseif ($row !== null) {
				$s->update('lap_notes_planned', $row['id'], ['note' => $note, 'updated_by' => Auth::userId()] + $stamp);
			} else {
				$s->insert('lap_notes_planned', ['plan_id' => $planId, 'seq' => $seq, 'note' => $note, 'updated_by' => Auth::userId()] + $stamp);
			}
			return 'planned';
		});
	}

	/**
	 * Text a person typed, after a row's notes. Text a person typed is never
	 * cut or dropped here: when the two don't fit the column, the notes
	 * (automatic text such as "refuel detected", or a planned note folded in
	 * earlier) give way, cut from their end or dropped. Text the notes
	 * already are, or end with, is not added again.
	 */
	public static function appendTyped(?string $notes, string $typed): string {
		return self::fit($notes, $typed, true);
	}

	/**
	 * A planned note, after a row's own notes (what was typed in the lap
	 * form, or automatic text): the row's notes stay whole and the planned
	 * note gives way, cut from its end or dropped, when the two don't fit.
	 */
	public static function foldPlanned(?string $notes, string $planned): string {
		return self::fit($notes, $planned, false);
	}

	/** "first · second" within MAX characters (code points); $keepSecond: which one stays whole. */
	private static function fit(?string $first, string $second, bool $keepSecond): string {
		$first = self::trim((string) $first);
		$second = self::trim($second);
		if ($second === '' || $first === $second || str_ends_with($first, self::JOIN . $second)) {
			return $first;
		}
		if ($first === '') {
			return mb_substr($second, 0, self::MAX);
		}
		$whole = $first . self::JOIN . $second;
		if (mb_strlen($whole) <= self::MAX) {
			return $whole;
		}
		$join = mb_strlen(self::JOIN);
		if ($keepSecond) {
			$second = mb_substr($second, 0, self::MAX);
			$cut = self::trim(mb_substr($first, 0, max(self::MAX - $join - mb_strlen($second), 0)));
			return $cut === '' ? $second : $cut . self::JOIN . $second;
		}
		$cut = self::trim(mb_substr($second, 0, max(self::MAX - $join - mb_strlen($first), 0)));
		return $cut === '' ? mb_substr($first, 0, self::MAX) : $first . self::JOIN . $cut;
	}

	/**
	 * $notes with a planned note folded into it ("notes · planned") taken
	 * back out; '' when nothing is left. Only an exact last segment is taken:
	 * anything else (a planned note foldPlanned had to cut, too) is left. The JS twin is
	 * RWInlineEdit.withoutPlanned (public/js/inline-edit.js); both run the
	 * cases in tests/fixtures/without-planned.json.
	 */
	public static function withoutPlanned(?string $notes, string $planned): string {
		$notes = self::trim((string) $notes);
		$planned = self::trim($planned);
		if ($planned === '') {
			return $notes;
		}
		if ($notes === $planned) {
			return '';
		}
		if (str_ends_with($notes, self::JOIN . $planned)) {
			return substr($notes, 0, strlen($notes) - strlen(self::JOIN . $planned));
		}
		return $notes;
	}

	/** Whitespace off both ends, as JavaScript's trim() takes it: Unicode spaces (no-break, ideographic) and line breaks too. */
	public static function trim(string $text): string {
		return (string) preg_replace('/^[\s\p{Z}\x{FEFF}]+|[\s\p{Z}\x{FEFF}]+$/u', '', $text);
	}

	/**
	 * A person's save of a lap's notes, rebased over what telemetry wrote since their copy: $base, $stored and
	 * $mine split into segments, those $isAuto says are automatic set apart. When the people's text in $stored is
	 * still $base's, the notes are not someone else's change: returns [base, mine] to merge with, mine carrying the
	 * automatic segments telemetry added since (after its own text, which stays whole). Null when someone changed
	 * the text.
	 *
	 * @param callable(string): bool $isAuto
	 * @return array{0: ?string, 1: ?string}|null
	 */
	public static function overAuto(?string $base, ?string $stored, ?string $mine, callable $isAuto): ?array {
		$parts = fn (?string $n) => array_values(array_filter(explode(self::JOIN, self::trim((string) $n)), fn ($p) => $p !== ''));
		$people = fn (?string $n) => array_values(array_filter($parts($n), fn ($p) => !$isAuto($p)));
		if ($people($base) !== $people($stored)) {
			return null;
		}
		if (self::trim((string) $mine) === self::trim((string) $base)) {
			return [$stored, $stored];
		}
		$autoBase = array_values(array_filter($parts($base), $isAuto));
		$autoStored = array_values(array_filter($parts($stored), $isAuto));
		// Automatic text telemetry took out since is taken out of mine too; text it added since is kept after mine.
		// Automatic text this person's copy had and they took out stays out.
		$out = array_values(array_filter($parts($mine), fn ($p) => !$isAuto($p) || !in_array($p, $autoBase, true) || in_array($p, $autoStored, true)));
		$notes = $out ? implode(self::JOIN, $out) : null;
		foreach ($autoStored as $a) {
			if (!in_array($a, $out, true) && !in_array($a, $autoBase, true)) {
				$notes = self::foldPlanned($notes, $a);
			}
		}
		return [$stored, $notes === '' ? null : $notes];
	}

	/** $notes with the segment $auto taken out of a joined note; null when nothing is left. A note without it comes back as it was. */
	public static function without(?string $notes, string $auto): ?string {
		if ($notes === null) {
			return null;
		}
		$kept = array_values(array_filter(explode(self::JOIN, $notes), fn ($part) => $part !== $auto));
		return count($kept) === count(explode(self::JOIN, $notes)) ? $notes : ($kept ? implode(self::JOIN, $kept) : null);
	}

	/**
	 * Insert a strategy_laps row ($row has plan_id and seq), appending the
	 * seq's planned note to its notes and deleting that note, in one transaction.
	 */
	public static function insertLap(Scope $s, array $row): string {
		return $s->transaction(function () use ($s, $row) {
			$planned = $s->one('SELECT id, note FROM lap_notes_planned WHERE plan_id = :plan AND seq = :seq AND team_id = :team_id FOR UPDATE', ['plan' => $row['plan_id'], 'seq' => (int) $row['seq']]);
			if ($planned !== null) {
				$row['notes'] = self::foldPlanned($row['notes'] ?? null, $planned['note']);
				$s->execute('DELETE FROM lap_notes_planned WHERE id = :id AND team_id = :team_id', ['id' => $planned['id']]);
			}
			return $s->insert('strategy_laps', $row, false);
		});
	}
}
