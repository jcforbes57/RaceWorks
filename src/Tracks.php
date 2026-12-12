<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Auth;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Uuid;

/**
 * Tracks a team can use: its own, and the shared master list (migration 067).
 *
 * A shared track (tracks.is_shared) is seen by every team, with its layouts, outline, sectors and corners, which keep
 * the team_id of the team the track was made in. Only a RaceWorks admin (site.admin) edits one. Any other team that
 * wants to change it makes its own copy (copy()), and a team's own track can give way to a shared one (switchTo()):
 * both move the team's events and sessions across, so they are the same move in opposite directions.
 *
 * What differs by team (distance and drive time from the shop, notes) is in the tracks columns on a team's own
 * track and in team_tracks on a shared one; find() lays the team's own values over the row either way.
 */
final class Tracks {
	/** The columns that belong to a team, not to the track. */
	public const TEAM_FIELDS = ['distance_from_base_km', 'drive_minutes_from_base', 'notes'];

	/** SQL: track alias $a is one the signed-in team can see (its own, or shared). Needs :team_id, which scope() fills. */
	public static function visible(string $a = 't'): string {
		return "({$a}.team_id = :team_id OR {$a}.is_shared = 1)";
	}

	/** SQL: a row of a track's own tables (layouts, outline, sector marks, corners), alias $a, the team can see. */
	public static function childVisible(string $a = ''): string {
		$p = $a === '' ? '' : $a . '.';
		return "({$p}team_id = :team_id OR {$p}track_id IN (SELECT st.id FROM tracks st WHERE st.is_shared = 1))";
	}

	/** A track the team can see, with the team's own distance, drive time and notes laid over it; null if none. */
	public static function find(Scope $s, ?string $id): ?array {
		if (!Uuid::valid($id)) {
			return null;
		}
		$row = $s->one(
			'SELECT t.*, tt.distance_from_base_km AS tt_distance, tt.drive_minutes_from_base AS tt_drive, tt.notes AS tt_notes
			 FROM tracks t LEFT JOIN team_tracks tt ON tt.track_id = t.id AND tt.team_id = :team_id
			 WHERE t.id = :id AND ' . self::visible(),
			['id' => $id],
		);
		if ($row === null) {
			return null;
		}
		if ((int) $row['is_shared'] === 1) {
			$row['distance_from_base_km'] = $row['tt_distance'];
			$row['drive_minutes_from_base'] = $row['tt_drive'];
			$row['notes'] = $row['tt_notes'];
		}
		unset($row['tt_distance'], $row['tt_drive'], $row['tt_notes']);
		$row['own'] = $row['team_id'] === $s->teamId();
		return $row;
	}

	public static function findOrFail(Scope $s, ?string $id): array {
		return self::find($s, $id) ?? throw new HttpException(404);
	}

	/** A layout of a track the team can see. */
	public static function layout(Scope $s, ?string $id): ?array {
		return Uuid::valid($id) ? $s->one('SELECT l.* FROM track_layouts l WHERE l.id = :id AND ' . self::childVisible('l'), ['id' => $id]) : null;
	}

	/** A track's layouts, default first. */
	public static function layouts(Scope $s, string $trackId): array {
		return $s->all('SELECT l.* FROM track_layouts l WHERE l.track_id = :track AND ' . self::childVisible('l') . ' ORDER BY l.is_default DESC, l.name', ['track' => $trackId]);
	}

	/** Whether the signed-in person may change the track itself (its details, layouts, sectors): their team's own, and a shared one only as a RaceWorks admin. */
	public static function editable(array $track): bool {
		return !empty($track['own']) && ((int) $track['is_shared'] === 0 || Auth::isSiteAdmin());
	}

	/** Refuse a change to a track the person may not edit (a 403 that says what to do instead). */
	public static function requireEditable(array $track): void {
		if (!self::editable($track)) {
			throw new HttpException(403, (int) $track['is_shared'] === 1
				? 'This is a shared track: only a RaceWorks admin changes it. Make your own copy to change it for your team.'
				: 'Not your team\'s track.');
		}
	}

	/** How many other teams have events or sessions on a track (a shared one can't stop being shared while any do). */
	public static function otherTeams(Scope $s, string $trackId): int {
		return (int) $s->value(
			'SELECT COUNT(DISTINCT x.team_id) FROM (
				SELECT e.team_id FROM events e WHERE e.track_id = :t
				UNION SELECT ts.team_id FROM track_sessions ts JOIN track_layouts l ON l.id = ts.layout_id WHERE l.track_id = :t
			 ) x WHERE x.team_id <> :team_id',
			['t' => $trackId],
		);
	}

	/**
	 * Share a team's own track, or stop sharing it. Sharing moves the team's distance, drive time and notes into
	 * team_tracks (other teams mustn't see them); unsharing moves them back. Returns an error, or null.
	 */
	public static function setShared(Scope $s, array $track, bool $shared): ?string {
		if (!$track['own'] || (int) $track['is_shared'] === (int) $shared) {
			return null;
		}
		if (!$shared && ($n = self::otherTeams($s, $track['id'])) > 0) {
			return 'Still shared: ' . plural($n, 'other team') . ' ' . ($n === 1 ? 'has' : 'have') . ' events or sessions here. They would lose the track.';
		}
		$s->transaction(function (Scope $s) use ($track, $shared): void {
			$id = $track['id'];
			if ($shared) {
				$raw = $s->one('SELECT distance_from_base_km, drive_minutes_from_base, notes FROM tracks WHERE team_id = :team_id AND id = :id', ['id' => $id]);
				self::saveTeamFields($s, $id, $raw ?? []);
				$s->update('tracks', $id, ['is_shared' => 1, 'distance_from_base_km' => null, 'drive_minutes_from_base' => null, 'notes' => null]);
			} else {
				$mine = $s->one('SELECT distance_from_base_km, drive_minutes_from_base, notes FROM team_tracks WHERE team_id = :team_id AND track_id = :id', ['id' => $id]) ?? [];
				$s->update('tracks', $id, ['is_shared' => 0] + array_intersect_key($mine, array_flip(self::TEAM_FIELDS)));
				$s->execute('DELETE FROM team_tracks WHERE team_id = :team_id AND track_id = :id', ['id' => $id]);
			}
		});
		return null;
	}

	/** The team's own distance, drive time and notes for a shared track. */
	public static function saveTeamFields(Scope $s, string $trackId, array $values): void {
		$v = [];
		foreach (self::TEAM_FIELDS as $f) {
			$v[$f] = $values[$f] ?? null;
		}
		$s->execute(
			'INSERT INTO team_tracks (team_id, track_id, distance_from_base_km, drive_minutes_from_base, notes, created_at, updated_at)
			 VALUES (:team_id, :t, :d, :m, :n, UTC_TIMESTAMP(), UTC_TIMESTAMP())
			 ON DUPLICATE KEY UPDATE distance_from_base_km = VALUES(distance_from_base_km), drive_minutes_from_base = VALUES(drive_minutes_from_base),
				notes = VALUES(notes), updated_at = VALUES(updated_at)',
			['t' => $trackId, 'd' => $v['distance_from_base_km'], 'm' => $v['drive_minutes_from_base'], 'n' => $v['notes']],
		);
	}

	/**
	 * The team's own copy of a shared track, to change as it likes: the track, its layouts, outline, sector marks and
	 * corners, with the team's distance, drive time and notes. The team's events and sessions on the shared track
	 * move to the copy. Returns the copy's id.
	 */
	public static function copy(Scope $s, array $shared): string {
		if ((int) $shared['is_shared'] !== 1) {
			throw new HttpException(400, 'Only a shared track is copied.');
		}
		return $s->transaction(function (Scope $s) use ($shared): string {
			$raw = $s->db()->one('SELECT * FROM tracks WHERE id = :id', ['id' => $shared['id']]);
			$row = array_diff_key($raw, array_flip(['id', 'team_id', 'is_shared', 'created_at', 'updated_at']));
			$row['copied_from'] = $shared['id'];
			foreach (self::TEAM_FIELDS as $f) {
				$row[$f] = $shared[$f] ?? null;   // find() put the team's own values here
			}
			$id = $s->insert('tracks', $row);
			$map = [];
			foreach ($s->db()->all('SELECT * FROM track_layouts WHERE track_id = :t', ['t' => $shared['id']]) as $l) {
				$layout = array_diff_key($l, array_flip(['id', 'team_id', 'created_at', 'updated_at']));
				$layout['track_id'] = $id;
				$map[$l['id']] = $s->insert('track_layouts', $layout);
			}
			self::copyChildren($s, $shared['id'], $id);
			self::repoint($s, $shared['id'], $id, $map);
			$s->execute('DELETE FROM team_tracks WHERE team_id = :team_id AND track_id = :t', ['t' => $shared['id']]);
			return $id;
		});
	}

	/**
	 * Give up a team's own track for a shared one: its events and sessions move to the shared track (each layout to
	 * the shared layout of the same name, else the one nearest its length), its distance, drive time and notes go
	 * with it unless the team already has some there, and the own track is deleted. Returns what moved where, to say.
	 *
	 * @return list<string>
	 */
	public static function switchTo(Scope $s, array $own, array $shared): array {
		if (!$own['own'] || (int) $own['is_shared'] === 1 || (int) $shared['is_shared'] !== 1) {
			throw new HttpException(400, 'Only a team\'s own track gives way to a shared one.');
		}
		$theirs = self::layouts($s, $shared['id']);
		$used = (int) $s->value(
			'SELECT (SELECT COUNT(*) FROM events e JOIN track_layouts l ON l.id = e.layout_id WHERE e.team_id = :team_id AND l.track_id = :t)
				+ (SELECT COUNT(*) FROM track_sessions ts JOIN track_layouts l ON l.id = ts.layout_id WHERE ts.team_id = :team_id AND l.track_id = :t)',
			['t' => $own['id']],
		);
		if (!$theirs && $used > 0) {
			throw new HttpException(409, 'The shared track has no layouts yet, so your sessions here would lose their lengths. Ask a RaceWorks admin to add them first.');
		}
		return $s->transaction(function (Scope $s) use ($own, $shared, $theirs): array {
			$map = [];
			$said = [];
			foreach ($s->all('SELECT * FROM track_layouts WHERE team_id = :team_id AND track_id = :t', ['t' => $own['id']]) as $l) {
				$match = null;
				foreach ($theirs as $x) {
					if (mb_strtolower(trim($x['name'])) === mb_strtolower(trim($l['name']))) {
						$match = $x;
						break;
					}
				}
				if ($match === null && $theirs) {
					usort($theirs, fn ($a, $b) => abs((float) $a['length_km'] - (float) $l['length_km']) <=> abs((float) $b['length_km'] - (float) $l['length_km']));
					$match = $theirs[0];
					$said[] = $l['name'] . ' became ' . $match['name'] . ' (the nearest length)';
				}
				if ($match !== null) {
					$map[$l['id']] = $match['id'];
				}
			}
			self::repoint($s, $own['id'], $shared['id'], $map);
			$has = $s->value('SELECT COUNT(*) FROM team_tracks WHERE team_id = :team_id AND track_id = :t', ['t' => $shared['id']]);
			if (!$has) {
				self::saveTeamFields($s, $shared['id'], $own);
			}
			$s->delete('tracks', $own['id']);
			return $said;
		});
	}

	/** Move the team's events and sessions from one track to another ($map: old layout id => new). */
	private static function repoint(Scope $s, string $from, string $to, array $map): void {
		foreach ($map as $old => $new) {
			$s->execute('UPDATE events SET layout_id = :new WHERE team_id = :team_id AND layout_id = :old', ['new' => $new, 'old' => $old]);
			$s->execute('UPDATE track_sessions SET layout_id = :new WHERE team_id = :team_id AND layout_id = :old', ['new' => $new, 'old' => $old]);
		}
		$s->execute('UPDATE events SET track_id = :to WHERE team_id = :team_id AND track_id = :from', ['to' => $to, 'from' => $from]);
	}

	/** Copy a track's outline, sector marks and corners onto another (the copy's own, in the team). */
	private static function copyChildren(Scope $s, string $from, string $to): void {
		$o = $s->db()->one('SELECT outline_json, source_lap_id, built_at FROM track_outlines WHERE track_id = :t', ['t' => $from]);
		if ($o !== null) {
			$s->execute(
				'INSERT INTO track_outlines (track_id, team_id, outline_json, source_lap_id, built_at) VALUES (:t, :team_id, :j, NULL, :b)',
				['t' => $to, 'j' => $o['outline_json'], 'b' => $o['built_at']],
			);
		}
		foreach (['track_sector_marks', 'track_corners'] as $table) {
			foreach ($s->db()->all("SELECT * FROM {$table} WHERE track_id = :t", ['t' => $from]) as $r) {
				$copy = array_diff_key($r, array_flip(['id', 'team_id']));
				$copy['track_id'] = $to;
				$s->insert($table, $copy, false);
			}
		}
	}

	/** Shared tracks this team's own track might be (same name or short name, or the one it was copied from), best first. */
	public static function sharedMatches(Scope $s, array $own): array {
		if ((int) $own['is_shared'] === 1) {
			return [];
		}
		// Shared tracks are every team's, so this reads past scope()'s team filter on purpose.
		$all = $s->db()->all('SELECT t.* FROM tracks t WHERE t.is_shared = 1 AND t.id <> :own ORDER BY t.name', ['own' => $own['id']]);
		$key = fn (?string $v) => preg_replace('/[^a-z0-9]/', '', mb_strtolower((string) $v));
		$scored = [];
		foreach ($all as $t) {
			$score = $t['id'] === $own['copied_from'] ? 3
				: ($key($t['name']) === $key($own['name']) ? 2
				: ($own['short_name'] && $key($t['short_name']) === $key($own['short_name']) ? 1 : 0));
			$scored[] = [$score, $t];
		}
		usort($scored, fn ($a, $b) => $b[0] <=> $a[0] ?: strcmp($a[1]['name'], $b[1]['name']));
		return array_map(fn ($x) => $x[1] + ['match' => $x[0] > 0], $scored);
	}
}
