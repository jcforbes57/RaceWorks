<?php
declare(strict_types=1);

namespace RaceWorks;

/**
 * Race-control messages from the series' public Google Sheet.
 *
 * WRL keeps one tab per race day ("WGI SATURDAY 2026", "Road ATL-Saturday",
 * "UMC SUNDAY") with rows added at the bottom:
 *   Time | Corner | Car # | Car # | Note | Status | Penalty / Action | notes | Final 1 Lap | Overturned Warning
 * A sheet shared as "anyone with the link can view" reads as CSV, one tab at
 * a time, with no key: /spreadsheets/d/{id}/gviz/tq?tqx=out:csv&gid={tab}.
 *
 * The tab for a day is the event's pick, else the best match of its name to
 * the weekday, year and track (see pickTab). Columns are found by their
 * headings, so a reordered sheet still reads.
 */
final class RaceControl {
	public const FRESH_SECONDS = 20;
	private const TABS_SECONDS = 600;

	/**
	 * What a row is:
	 *   session   no car named: green, checker, black flag all, debris…
	 *   incident  a car, no action ("4 off and continued", "NO ACTION REQUIRED")
	 *   warning   a warning (track limits, code 35, blocking): they add up
	 *   penalty   anything else given: laps, drive through, stop and go, a hold…
	 * An overturned decision counts as no action.
	 */
	public static function kind(array $row): string {
		if (!$row['cars']) {
			return 'session';
		}
		$action = trim($row['penalty']);
		if ($action === '' || preg_match('/^(no action|none|n\/?a|-)/i', $action) || preg_match('/^(y|yes|x|overturned)/i', trim($row['overturned']))) {
			return 'incident';
		}
		return preg_match('/warning|warned/i', $action) ? 'warning' : 'penalty';
	}

	/** The sheet id from any link to it, or null. */
	public static function sheetId(?string $url): ?string {
		return $url && preg_match('#/spreadsheets/d/([A-Za-z0-9_-]{20,})#', $url, $m) ? $m[1] : null;
	}

	/** A tab id (gid) from a link to one tab ("…#gid=123" or "…?gid=123"). */
	public static function gidFromUrl(?string $url): ?string {
		return $url && preg_match('/[#?&]gid=(\d+)/', $url, $m) ? $m[1] : null;
	}

	/**
	 * The sheet's tabs in order: [['gid' => …, 'name' => …], …]. Read from
	 * the sheet's own page, so it can stop working if Google changes that
	 * page; then events pick their tab from a pasted tab link instead.
	 */
	public static function tabs(string $sheetId): array {
		$r = Http::cached('rc-tabs:' . $sheetId, 'https://docs.google.com/spreadsheets/d/' . $sheetId . '/edit', self::TABS_SECONDS);
		return $r['body'] ? self::parseTabs($r['body']) : [];
	}

	public static function parseTabs(string $html): array {
		preg_match_all('/\[(\d+),0,\\\\"(\d+)\\\\",\[\{\\\\"1\\\\":\[\[0,0,\\\\"((?:[^"\\\\]|\\\\\\\\.)*?)\\\\"/', $html, $m, PREG_SET_ORDER);
		$out = [];
		foreach ($m as $x) {
			$name = trim(json_decode('"' . str_replace('\\\\', '\\', $x[3]) . '"') ?? $x[3]);
			$out[(int) $x[1]] = ['gid' => $x[2], 'name' => $name];
		}
		ksort($out);
		return array_values($out);
	}

	/**
	 * The tab for a race day: its weekday must be in the name; the year (when
	 * the name has one) must match; the more of the track's words it has, the
	 * better. Ties go to the later tab (newer). Null when nothing fits.
	 *
	 * @param string[] $trackWords e.g. ["watkins", "glen", "wgi"]
	 */
	public static function pickTab(array $tabs, string $date, array $trackWords): ?array {
		$ts = strtotime($date);
		$weekday = strtolower(date('l', $ts));
		$year = date('Y', $ts);
		$words = array_values(array_filter(array_map(fn ($w) => strtolower(trim($w)), $trackWords), fn ($w) => strlen($w) >= 3 && !in_array($w, ['the', 'raceway', 'park', 'motorsports', 'international', 'circuit', 'speedway'], true)));
		$best = null;
		$bestScore = 0;
		foreach ($tabs as $tab) {
			$name = strtolower($tab['name']);
			if (str_contains($name, 'copy of') || !preg_match('/\b' . $weekday . '\b|' . $weekday . '/', $name)) {
				continue;
			}
			$tabYear = preg_match('/\b(20\d\d)\b/', $name, $y) ? $y[1] : (preg_match('/\b(\d\d)\b/', $name, $y2) ? '20' . $y2[1] : null);
			if ($tabYear !== null && $tabYear !== $year) {
				continue;
			}
			$score = 1 + ($tabYear === $year ? 2 : 0);
			foreach ($words as $w) {
				if (preg_match('/\b' . preg_quote($w, '/') . '/', $name)) {
					$score += 3;
				}
			}
			if ($score < 4) {
				continue;   // a weekday alone isn't enough: it needs the track too
			}
			if ($score >= $bestScore) {
				$best = $tab;
				$bestScore = $score;
			}
		}
		return $best;
	}

	/** Words that name a track: its name, short name and city ("Watkins Glen", "WGI"). */
	public static function trackWords(?array $track): array {
		if (!$track) {
			return [];
		}
		$words = preg_split('/[^A-Za-z0-9]+/', trim(($track['name'] ?? '') . ' ' . ($track['short_name'] ?? '') . ' ' . ($track['city'] ?? '')));
		return array_values(array_filter($words));
	}

	/**
	 * Which sheet and tab an event day reads: ['sheet', 'gid', 'tab', 'auto']
	 * or ['error' => why]. The event's pick for the day wins; else pickTab.
	 */
	public static function source(\RaceWorks\Core\Scope $s, array $event, string $date): array {
		$series = $event['series_id'] ? $s->find('series', $event['series_id']) : null;
		$sheet = self::sheetId($series['race_control_sheet'] ?? null);
		if (!$sheet) {
			return ['error' => $series ? 'Add the race control sheet link to the series (' . $series['name'] . ').' : 'Set the event\'s series to show its race control messages.'];
		}
		$chosen = json_decode((string) ($event['race_control_tabs'] ?? ''), true) ?: [];
		$tabs = self::tabs($sheet);
		if (isset($chosen[$date])) {
			$name = null;
			foreach ($tabs as $t) {
				if ($t['gid'] === (string) $chosen[$date]) {
					$name = $t['name'];
				}
			}
			return ['sheet' => $sheet, 'gid' => (string) $chosen[$date], 'tab' => $name ?? 'the chosen tab', 'auto' => false];
		}
		$track = $event['track_id'] ? $s->find('tracks', $event['track_id']) : null;
		$tab = self::pickTab($tabs, $date, self::trackWords($track));
		if (!$tab) {
			return ['error' => 'No race control tab for ' . date('l', strtotime($date)) . ' found yet: it may not be started, or pick it on the event.', 'sheet' => $sheet];
		}
		return ['sheet' => $sheet, 'gid' => $tab['gid'], 'tab' => trim($tab['name']), 'auto' => true];
	}

	/** One tab's rows (cached FRESH_SECONDS). */
	public static function rows(string $sheetId, string $gid): array {
		$url = 'https://docs.google.com/spreadsheets/d/' . $sheetId . '/gviz/tq?tqx=out:csv&gid=' . $gid;
		$r = Http::cached('rc:' . $sheetId . ':' . $gid, $url, self::FRESH_SECONDS);
		return ['rows' => $r['body'] ? self::parse($r['body']) : [], 'fetched_at' => $r['fetched_at'], 'stale' => $r['stale'], 'ok' => $r['body'] !== null];
	}

	/**
	 * CSV → messages, oldest first:
	 * [time, corner, cars[], note, status, penalty, notes, final_lap, overturned, kind]
	 * (kind: see kind()).
	 */
	public static function parse(string $csv): array {
		$fh = fopen('php://temp', 'r+');
		fwrite($fh, $csv);
		rewind($fh);
		$header = fgetcsv($fh, 0, ',', '"', '');
		if (!$header) {
			return [];
		}
		// Columns by heading. The first heading is a paragraph ending in "Time".
		$col = ['cars' => []];
		foreach ($header as $i => $h) {
			$h = strtolower(trim((string) $h));
			if ($i === 0 || preg_match('/\btime$/', $h)) {
				$col['time'] ??= $i;
			} elseif (str_starts_with($h, 'corner')) {
				$col['corner'] ??= $i;
			} elseif (str_starts_with($h, 'car')) {
				$col['cars'][] = $i;
			} elseif (str_starts_with($h, 'note')) {
				$col['note'] ??= $i;
			} elseif ($h === 'status') {
				$col['status'] ??= $i;
			} elseif (str_starts_with($h, 'penalty')) {
				$col['penalty'] ??= $i;
			} elseif (str_contains($h, 'key') || str_contains($h, 'other notes')) {
				$col['notes'] ??= $i;
			} elseif (str_starts_with($h, 'final')) {
				$col['final'] ??= $i;
			} elseif (str_contains($h, 'overturn')) {
				$col['overturned'] ??= $i;
			}
		}
		$get = fn (array $r, ?int $i) => $i === null ? '' : trim((string) ($r[$i] ?? ''));
		$out = [];
		while (($r = fgetcsv($fh, 0, ',', '"', '')) !== false) {
			$cars = [];
			foreach ($col['cars'] as $i) {
				foreach (preg_split('/[\s,&\/]+/', $get($r, $i)) as $c) {
					if (preg_match('/^#?(\d{1,4}[A-Za-z]?)$/', $c, $m)) {
						$cars[] = $m[1];
					}
				}
			}
			$row = [
				'time' => $get($r, $col['time'] ?? null),
				'corner' => $get($r, $col['corner'] ?? null),
				'cars' => array_values(array_unique($cars)),
				'note' => $get($r, $col['note'] ?? null),
				'status' => $get($r, $col['status'] ?? null),
				'penalty' => $get($r, $col['penalty'] ?? null),
				'notes' => $get($r, $col['notes'] ?? null),
				'final_lap' => $get($r, $col['final'] ?? null),
				'overturned' => $get($r, $col['overturned'] ?? null),
			];
			if ($row['note'] === '' && $row['penalty'] === '' && !$row['cars']) {
				continue;   // empty row
			}
			$row['kind'] = self::kind($row);
			$out[] = $row;
		}
		fclose($fh);
		return $out;
	}
}
