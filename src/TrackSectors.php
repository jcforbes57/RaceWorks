<?php
declare(strict_types=1);

namespace RaceWorks;

use RaceWorks\Core\Scope;

/**
 * A track's sector boundaries and corners, defined by a person once per track
 * (track_sector_marks, track_corners) and read by the run sheet's lap
 * timeline, the live overlay and the bridge's predicted-lap timer.
 *
 * Everything is placed on the track's outline (TrackMap::outlineFor): a mark is
 * snapped to the nearest point on it, and its distance along the lap is
 * metres from the start/finish line (the outline's first point) following the
 * outline. The flat-plane maths is the same as public/js/track-map-core.js
 * (equirectangular about the first point, 111320 m per degree), so a distance
 * worked out here is the one the browser reads off the same outline.
 *
 * The start/finish line is the implicit first boundary: N marks make N+1
 * sectors, in order along the lap whatever order they were placed in.
 */
final class TrackSectors {
	/** What save() answers when the editor's copy is out of date. */
	public const CONFLICT = 'Someone else changed this track\'s sectors since you opened it. Reload the page to see their changes before saving yours.';
	public const API_VERSION = 1;
	public const MAX_MARKS = 30;
	public const MAX_CORNERS = 60;
	/** A mark closer than this to the line or to another mark is the same boundary. */
	public const MIN_GAP_M = 30.0;
	private const M_PER_DEG = 111320.0;

	/**
	 * The outline laid flat: x east, y north in metres from its first point,
	 * the distance along the lap at each point (cum) and the lap's length
	 * with the closing segment back to the line. Null for fewer than 3 points.
	 *
	 * @param list<array{0: float, 1: float}> $outline
	 * @return ?array{lat0: float, lon0: float, k: float, pts: list<array{0: float, 1: float}>, cum: list<float>, length: float}
	 */
	public static function flatten(array $outline): ?array {
		$src = array_values(array_filter($outline, fn ($p) => is_array($p) && isset($p[0], $p[1]) && is_numeric($p[0]) && is_numeric($p[1])));
		if (count($src) < 3) {
			return null;
		}
		$lat0 = (float) $src[0][0];
		$lon0 = (float) $src[0][1];
		$k = cos(deg2rad($lat0));
		$pts = array_map(fn ($p) => [((float) $p[1] - $lon0) * self::M_PER_DEG * $k, ((float) $p[0] - $lat0) * self::M_PER_DEG], $src);
		$cum = [0.0];
		for ($i = 1; $i < count($pts); $i++) {
			$cum[] = $cum[$i - 1] + hypot($pts[$i][0] - $pts[$i - 1][0], $pts[$i][1] - $pts[$i - 1][1]);
		}
		$last = count($pts) - 1;
		$length = $cum[$last] + hypot($pts[0][0] - $pts[$last][0], $pts[0][1] - $pts[$last][1]);
		return $length > 0 ? ['lat0' => $lat0, 'lon0' => $lon0, 'k' => $k, 'pts' => $pts, 'cum' => $cum, 'length' => $length] : null;
	}

	/**
	 * Where a point falls on the flattened outline: its nearest point.
	 *
	 * @return array{m: float, offset_m: float, lat: float, lon: float}
	 *   m: metres along the lap from the line, offset_m: how far the point was from the outline,
	 *   lat/lon: the snapped point
	 */
	public static function project(array $flat, float $lat, float $lon): array {
		$x = ($lon - $flat['lon0']) * self::M_PER_DEG * $flat['k'];
		$y = ($lat - $flat['lat0']) * self::M_PER_DEG;
		$pts = $flat['pts'];
		$n = count($pts);
		$best = INF;
		$bm = 0.0;
		$bx = $by = 0.0;
		for ($i = 0; $i < $n; $i++) {
			$a = $pts[$i];
			$b = $pts[($i + 1) % $n];
			$dx = $b[0] - $a[0];
			$dy = $b[1] - $a[1];
			$len2 = $dx * $dx + $dy * $dy;
			$t = $len2 > 0 ? max(0.0, min(1.0, (($x - $a[0]) * $dx + ($y - $a[1]) * $dy) / $len2)) : 0.0;
			$px = $a[0] + $t * $dx;
			$py = $a[1] + $t * $dy;
			$d = hypot($x - $px, $y - $py);
			if ($d < $best) {
				$best = $d;
				$bm = $flat['cum'][$i] + $t * sqrt($len2);
				[$bx, $by] = [$px, $py];
			}
		}
		return [
			'm' => fmod($bm, $flat['length']),
			'offset_m' => $best,
			'lat' => $flat['lat0'] + $by / self::M_PER_DEG,
			'lon' => $flat['lon0'] + $bx / (self::M_PER_DEG * $flat['k']),
		];
	}

	/** The track's name as the API's slug: its short name when it has one, else its name. */
	public static function slugOf(array $track): string {
		$short = TrackMap::slug((string) ($track['short_name'] ?? ''));
		return $short !== '' ? $short : TrackMap::slug((string) $track['name']);
	}

	/** A track the team can see (its own, or shared) by id, or by slug (short name or full name, as TrackMap::slug writes it). */
	public static function find(Scope $s, string $idOrSlug): ?array {
		$byId = Tracks::find($s, $idOrSlug);
		if ($byId !== null) {
			return $byId;
		}
		$slug = TrackMap::slug($idOrSlug);
		// The team's own first: its copy of a shared track answers to the same slug.
		foreach ($s->all('SELECT t.* FROM tracks t WHERE ' . Tracks::visible() . ' ORDER BY t.team_id = :team_id DESC, t.name') as $t) {
			if ($slug !== '' && ($slug === TrackMap::slug((string) $t['short_name']) || $slug === TrackMap::slug((string) $t['name']))) {
				return $t;
			}
		}
		return null;
	}

	/**
	 * What is stored for a track: boundaries (as placed) and all corners.
	 *
	 * @return array{marks: list<array>, corners: list<array>}
	 */
	public static function stored(Scope $s, string $trackId): array {
		return [
			'marks' => $s->all('SELECT id, name, sector_name, lat, lon FROM track_sector_marks WHERE ' . Tracks::childVisible() . ' AND track_id = :t ORDER BY created_at, id', ['t' => $trackId]),
			'corners' => $s->all('SELECT id, number, name, lat, lon, confirmed FROM track_corners WHERE ' . Tracks::childVisible() . ' AND track_id = :t ORDER BY number', ['t' => $trackId]),
		];
	}

	/** A fingerprint of what is stored for a track (boundaries, corners, sector names): the editor sends back the one it loaded and save() refuses if it moved. */
	public static function version(Scope $s, array $track): string {
		$st = self::stored($s, $track['id']);
		return substr(sha1(json_encode([$st['marks'], $st['corners'], $track['last_sector_name'] ?? null])), 0, 16);
	}

	/**
	 * The document the editor and the API serve for a track.
	 *
	 * boundaries and corners carry distance_m/frac from the outline (null when the track has
	 * no outline yet); boundaries are in lap order. $confirmedOnly drops corners nobody has
	 * confirmed, which is what everything on air uses.
	 */
	public static function document(Scope $s, array $track, int $nowMs, bool $confirmedOnly): array {
		[$outline, $source] = TrackMap::outlineFor($s, $track, null, $nowMs);
		return self::build($s, $track, $outline, $source, $confirmedOnly);
	}

	/**
	 * Just the boundaries in lap order, for the run sheet's lap timeline (which already has the outline
	 * from the map): { length_m, boundaries: [{n, name, frac, distance_m}] }, or null without an outline
	 * or any boundary.
	 *
	 * @param ?list<array{0: float, 1: float}> $outline
	 */
	public static function boundariesFor(Scope $s, string $trackId, ?array $outline): ?array {
		$flat = $outline !== null ? self::flatten($outline) : null;
		$rows = $flat !== null ? $s->all('SELECT name, lat, lon FROM track_sector_marks WHERE ' . Tracks::childVisible() . ' AND track_id = :t', ['t' => $trackId]) : [];
		if ($flat === null || !$rows) {
			return null;
		}
		$marks = [];
		foreach ($rows as $r) {
			$m = self::project($flat, (float) $r['lat'], (float) $r['lon'])['m'];
			$marks[] = ['name' => $r['name'] !== null && $r['name'] !== '' ? $r['name'] : null, 'frac' => round($m / $flat['length'], 6), 'distance_m' => round($m, 1)];
		}
		usort($marks, fn ($a, $b) => $a['distance_m'] <=> $b['distance_m']);
		foreach ($marks as $i => &$m) {
			$m = ['n' => $i + 1] + $m;
		}
		return ['length_m' => round($flat['length'], 1), 'boundaries' => $marks];
	}

	private static function build(Scope $s, array $track, ?array $outline, ?string $source, bool $confirmedOnly): array {
		if ($outline !== null && count($outline) > TrackOutline::MAX_POINTS) {
			$outline = TrackOutline::simplify($outline, TrackOutline::MAX_POINTS);
		}
		$flat = $outline !== null ? self::flatten($outline) : null;
		$stored = self::stored($s, $track['id']);

		$place = function (array $row) use ($flat): array {
			$out = ['lat' => (float) $row['lat'], 'lon' => (float) $row['lon'], 'distance_m' => null, 'frac' => null];
			if ($flat !== null) {
				$p = self::project($flat, $out['lat'], $out['lon']);
				$out['distance_m'] = round($p['m'], 1);
				$out['frac'] = round($p['m'] / $flat['length'], 6);
			}
			return $out;
		};

		$marks = [];
		$closing = [];   // mark id => name of the sector it closes
		foreach ($stored['marks'] as $m) {
			$closing[$m['id']] = self::name($m['sector_name'] ?? null);
			$marks[] = ['id' => $m['id'], 'name' => $m['name'] !== null && $m['name'] !== '' ? $m['name'] : null] + $place($m);
		}
		usort($marks, fn ($a, $b) => ($a['distance_m'] ?? 0) <=> ($b['distance_m'] ?? 0));
		foreach ($marks as $i => &$m) {
			$m = ['n' => $i + 1] + $m;
		}
		unset($m);

		$names = array_map(fn ($m) => $closing[$m['id']], $marks);
		$names[] = self::name($track['last_sector_name'] ?? null);
		while ($names && end($names) === null) {
			array_pop($names);
		}

		$corners = [];
		foreach ($stored['corners'] as $c) {
			if ($confirmedOnly && !(int) $c['confirmed']) {
				continue;
			}
			$corners[] = ['id' => $c['id'], 'number' => (int) $c['number'], 'name' => $c['name'] !== null && $c['name'] !== '' ? $c['name'] : null, 'confirmed' => (bool) (int) $c['confirmed']] + $place($c);
		}
		usort($corners, fn ($a, $b) => ($a['distance_m'] ?? $a['number']) <=> ($b['distance_m'] ?? $b['number']));
		// Nobody has placed a corner on this track yet: offer the ones the outline suggests.
		$predicted = $stored['corners'] ? [] : self::predictedCorners($outline);

		$length = $flat !== null ? round($flat['length'], 1) : null;
		return [
			'v' => self::API_VERSION,
			'id' => $track['id'],
			'slug' => self::slugOf($track),
			'name' => $track['name'],
			'short_name' => $track['short_name'] !== null && $track['short_name'] !== '' ? $track['short_name'] : null,
			'outline' => $outline,
			'outline_source' => $source,
			'length_m' => $length,
			'boundaries' => $marks,
			'sectors' => $length !== null ? self::sectors($marks, $length, $names) : [],
			'sector_names' => $names,
			'corners' => $corners,
			'predicted_corners' => $predicted,
		];
	}

	/**
	 * Corners found from the outline's curvature (TrackCorners), shaped like stored ones but
	 * predicted: true, confirmed: false and no id. The outline is capped at the size the API
	 * serves first, so the editor, the API and the run sheet all detect on the same points.
	 *
	 * @param ?list<array{0: float, 1: float}> $outline
	 * @return list<array>
	 */
	public static function predictedCorners(?array $outline): array {
		if ($outline === null) {
			return [];
		}
		if (count($outline) > TrackOutline::MAX_POINTS) {
			$outline = TrackOutline::simplify($outline, TrackOutline::MAX_POINTS);
		}
		return array_map(fn ($c) => [
			'number' => $c['number'], 'name' => null, 'predicted' => true, 'confirmed' => false,
			'lat' => $c['lat'], 'lon' => $c['lon'], 'distance_m' => $c['distance_m'], 'frac' => $c['frac'], 'turn_deg' => $c['turn_deg'],
		], TrackCorners::detect($outline));
	}

	/**
	 * The corners the run sheet's lap timeline draws, from the outline the map already has:
	 * the stored ones when there are any (confirmed or not), else the predicted ones.
	 * [{number, name, frac, distance_m, confirmed, predicted}] in lap order, [] without an outline.
	 *
	 * @param ?list<array{0: float, 1: float}> $outline
	 */
	public static function cornersFor(Scope $s, string $trackId, ?array $outline): array {
		$flat = $outline !== null ? self::flatten($outline) : null;
		if ($flat === null) {
			return [];
		}
		$rows = $s->all('SELECT number, name, lat, lon, confirmed FROM track_corners WHERE ' . Tracks::childVisible() . ' AND track_id = :t', ['t' => $trackId]);
		if (!$rows) {
			return array_map(fn ($c) => ['number' => $c['number'], 'name' => null, 'frac' => $c['frac'], 'distance_m' => $c['distance_m'], 'confirmed' => false, 'predicted' => true], self::predictedCorners($outline));
		}
		$out = [];
		foreach ($rows as $r) {
			$m = self::project($flat, (float) $r['lat'], (float) $r['lon'])['m'];
			$out[] = ['number' => (int) $r['number'], 'name' => self::name($r['name']), 'frac' => round($m / $flat['length'], 6), 'distance_m' => round($m, 1), 'confirmed' => (bool) (int) $r['confirmed'], 'predicted' => false];
		}
		usort($out, fn ($a, $b) => $a['distance_m'] <=> $b['distance_m']);
		return $out;
	}

	/**
	 * N boundaries in lap order make N+1 sectors: the first starts on the line, the last ends on it.
	 *
	 * @param list<array> $marks lap order, with distance_m
	 * @return list<array{n: int, name: ?string, start_m: float, end_m: float, length_m: float, share: float}>
	 */
	public static function sectors(array $marks, float $length, array $names = []): array {
		$edges = array_merge([0.0], array_map(fn ($m) => (float) $m['distance_m'], $marks), [$length]);
		$out = [];
		for ($i = 0; $i < count($edges) - 1; $i++) {
			$out[] = [
				'n' => $i + 1,
				'name' => $names[$i] ?? null,
				'start_m' => round($edges[$i], 1),
				'end_m' => round($edges[$i + 1], 1),
				'length_m' => round($edges[$i + 1] - $edges[$i], 1),
				'share' => round(($edges[$i + 1] - $edges[$i]) / $length, 4),
			];
		}
		return $out;
	}

	/**
	 * Replace a track's sector marks and corners with what the editor sent:
	 * { boundaries: [{id?, name?, lat, lon}], corners: [{id?, number, name?, lat, lon, confirmed}] }.
	 * Marks are snapped to the outline first (when there is one). Returns the problems found,
	 * nothing written when there are any.
	 *
	 * @return list<string>
	 */
	public static function save(Scope $s, array $track, array $doc, int $nowMs): array {
		$errors = [];
		$marks = $doc['boundaries'] ?? [];
		$corners = $doc['corners'] ?? [];
		if (!is_array($marks) || !is_array($corners)) {
			return ['boundaries and corners must be lists.'];
		}
		if (count($marks) > self::MAX_MARKS) {
			$errors[] = 'At most ' . self::MAX_MARKS . ' sector boundaries.';
		}
		if (count($corners) > self::MAX_CORNERS) {
			$errors[] = 'At most ' . self::MAX_CORNERS . ' corners.';
		}
		if ($errors) {
			return $errors;
		}
		[$outline] = TrackMap::outlineFor($s, $track, null, $nowMs);
		$flat = $outline !== null ? self::flatten($outline) : null;

		$cleanMarks = [];
		foreach (array_values($marks) as $i => $m) {
			$pt = self::point($m);
			if ($pt === null) {
				$errors[] = 'Boundary ' . ($i + 1) . ' has no valid position.';
				continue;
			}
			$along = null;
			if ($flat !== null) {
				$p = self::project($flat, $pt[0], $pt[1]);
				$pt = [$p['lat'], $p['lon']];
				$along = $p['m'];
			}
			$cleanMarks[] = ['id' => $m['id'] ?? null, 'name' => self::name($m['name'] ?? null), 'sector_name' => self::name($m['sector_name'] ?? null), 'lat' => $pt[0], 'lon' => $pt[1], 'm' => $along];
		}
		if ($flat !== null) {
			usort($cleanMarks, fn ($a, $b) => $a['m'] <=> $b['m']);
			$prev = 0.0;
			foreach ($cleanMarks as $m) {
				if ($m['m'] - $prev < self::MIN_GAP_M) {
					$errors[] = 'Two boundaries are within ' . (int) self::MIN_GAP_M . ' m of each other or of the start/finish line.';
					break;
				}
				$prev = $m['m'];
			}
			if ($cleanMarks && $flat['length'] - end($cleanMarks)['m'] < self::MIN_GAP_M) {
				$errors[] = 'A boundary is within ' . (int) self::MIN_GAP_M . ' m of the start/finish line.';
			}
		}

		$lastName = self::name($doc['last_sector_name'] ?? null);

		$cleanCorners = [];
		$seen = [];
		foreach (array_values($corners) as $i => $c) {
			$pt = self::point($c);
			$number = $c['number'] ?? null;
			if ($pt === null || !is_numeric($number) || (int) $number != $number || $number < 1 || $number > 999) {
				$errors[] = 'Corner ' . ($i + 1) . ' needs a position and a number from 1 to 999.';
				continue;
			}
			if (isset($seen[(int) $number])) {
				$errors[] = 'Two corners are numbered ' . (int) $number . '.';
				continue;
			}
			$seen[(int) $number] = true;
			if ($flat !== null) {
				$p = self::project($flat, $pt[0], $pt[1]);
				$pt = [$p['lat'], $p['lon']];
			}
			$cleanCorners[] = ['id' => $c['id'] ?? null, 'number' => (int) $number, 'name' => self::name($c['name'] ?? null), 'lat' => $pt[0], 'lon' => $pt[1], 'confirmed' => !empty($c['confirmed']) ? 1 : 0];
		}
		if ($errors) {
			return $errors;
		}

		return $s->transaction(function (Scope $s) use ($track, $cleanMarks, $cleanCorners, $lastName, $doc) {
			// The track row is locked first, so of two saves racing from the same version one waits, then sees the other's change and is refused.
			$fresh = $s->one('SELECT * FROM tracks WHERE team_id = :team_id AND id = :t FOR UPDATE', ['t' => $track['id']]);
			if ($fresh === null || (isset($doc['version']) && !hash_equals(self::version($s, $fresh), (string) $doc['version']))) {
				return [self::CONFLICT];
			}
			$s->execute('UPDATE tracks SET last_sector_name = :n WHERE team_id = :team_id AND id = :t', ['n' => $lastName, 't' => $track['id']]);
			$s->execute('DELETE FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $track['id']]);
			$s->execute('DELETE FROM track_corners WHERE team_id = :team_id AND track_id = :t', ['t' => $track['id']]);
			foreach ($cleanMarks as $m) {
				$s->insert('track_sector_marks', ['id' => self::freeId($s, 'track_sector_marks', $m['id']), 'track_id' => $track['id'], 'name' => $m['name'], 'sector_name' => $m['sector_name'], 'lat' => round($m['lat'], 6), 'lon' => round($m['lon'], 6)], false);
			}
			foreach ($cleanCorners as $c) {
				$s->insert('track_corners', ['id' => self::freeId($s, 'track_corners', $c['id']), 'track_id' => $track['id'], 'number' => $c['number'], 'name' => $c['name'], 'lat' => round($c['lat'], 6), 'lon' => round($c['lon'], 6), 'confirmed' => $c['confirmed']], false);
			}
			$s->audit('tracks', $track['id'], 'update', ['sectors' => [null, count($cleanMarks) . ' boundaries, ' . count($cleanCorners) . ' corners']]);
			return [];
		});
	}

	/** The id the editor made for a row if it is a UUID nobody holds yet (ids are global, so another team's row can't be clobbered or collided with), else null for a new one. */
	private static function freeId(Scope $s, string $table, mixed $id): ?string {
		if (!is_string($id) || !\RaceWorks\Core\Uuid::valid($id)) {
			return null;
		}
		return $s->db()->value("SELECT COUNT(*) FROM `{$table}` WHERE id = :id", ['id' => $id]) ? null : $id;
	}

	/** @return ?array{0: float, 1: float} */
	private static function point(mixed $row): ?array {
		if (!is_array($row) || !isset($row['lat'], $row['lon']) || !is_numeric($row['lat']) || !is_numeric($row['lon'])) {
			return null;
		}
		$lat = (float) $row['lat'];
		$lon = (float) $row['lon'];
		return abs($lat) <= 90 && abs($lon) <= 180 ? [$lat, $lon] : null;
	}

	private static function name(mixed $v): ?string {
		$v = is_string($v) ? trim($v) : '';
		return $v === '' ? null : mb_substr($v, 0, 60);
	}
}
