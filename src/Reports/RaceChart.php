<?php
declare(strict_types=1);

namespace RaceWorks\Reports;

/**
 * The race's strategy chart as SVG: a row per car in finishing order, a bar per stint along race time, the gaps
 * between bars its stops, and the cautions shaded behind, so a stop under yellow shows as a gap inside a band.
 * Named cars (Race::NAMED, and ours) take their colour from the field charts; the rest are grey. Each stint's
 * <title> is its hover text: driver, laps and median green lap.
 */
final class RaceChart {
	public const W = 1000;
	private const LABEL = 70;
	private const R = 10;
	private const TOP = 22;
	private const ROW = 22;
	private const GAP = 4;

	public static function strategy(array $race): string {
		$end = max(1, (int) $race['end']);
		$plotW = self::W - self::LABEL - self::R;
		$sx = fn (int $ms): float => self::LABEL + $ms / $end * $plotW;
		$rows = count($race['cars']);
		$height = self::TOP + $rows * (self::ROW + self::GAP) + 6;
		$o = [];
		foreach ($race['cautions'] as $p) {
			$x1 = $sx($p['from']);
			$o[] = '<rect class="rpt-caution' . ($p['red'] ? ' rpt-red-flag' : '') . '" x="' . self::n($x1) . '" y="' . self::TOP . '" width="' . self::n(max(1.5, $sx($p['to']) - $x1)) . '" height="' . ($height - self::TOP - 4) . '">'
				. '<title>' . e(($p['red'] ? 'Red flag ' : 'Caution ') . Race::duration($p['from']) . '–' . Race::duration($p['to'])) . '</title></rect>';
		}
		// Race time along the top: every 30 minutes (15 for a race under three hours).
		$step = $end > 3 * 3600000 ? 1800000 : 900000;
		for ($t = 0; $t <= $end; $t += $step) {
			$x = self::n($sx($t));
			$o[] = '<line class="rpt-grid" x1="' . $x . '" x2="' . $x . '" y1="' . (self::TOP - 4) . '" y2="' . ($height - 4) . '"/>';
			$o[] = '<text class="rpt-tick" x="' . $x . '" y="' . (self::TOP - 8) . '" text-anchor="middle">' . intdiv($t, 3600000) . ':' . sprintf('%02d', intdiv($t % 3600000, 60000)) . '</text>';
		}
		foreach ($race['cars'] as $i => $c) {
			$y = self::TOP + $i * (self::ROW + self::GAP);
			$slot = $race['named'][$c['n']] ?? null;
			$colour = $slot === null ? 'var(--rpt-neutral)' : 'var(--rpt-' . $slot . ')';
			$o[] = '<text class="rpt-row-label' . ($c['ours'] ? ' rpt-ours' : '') . '" x="' . (self::LABEL - 8) . '" y="' . ($y + self::ROW / 2) . '" dy="0.35em" text-anchor="end">'
				. 'P' . $c['pos'] . ' #' . e($c['n']) . '</text>';
			foreach ($c['stints'] as $s) {
				$x1 = $sx($s['from']);
				$w = max(1.0, $sx($s['to']) - $x1);
				$tip = '#' . $c['n'] . ($s['driver'] ? ' · ' . $s['driver'] : '') . ' · laps ' . $s['firstLap'] . '–' . $s['lastLap'] . ' (' . $s['laps'] . ')'
					. ($s['median'] !== null ? ' · median green lap ' . Race::lap($s['median']) : '');
				$o[] = '<g><title>' . e($tip) . '</title><rect class="rpt-stint' . ($slot === null ? ' rpt-stint-muted' : '') . '" x="' . self::n($x1) . '" y="' . $y . '" width="' . self::n($w) . '" height="' . self::ROW . '" rx="3" style="fill:' . $colour . ';stroke:' . $colour . '"/>';
				// Inside the bar, when it fits: the driver and the stint's median green lap.
				$text = trim(($s['driver'] ? self::short($s['driver']) : '') . ($s['median'] !== null ? ' ' . Race::lap($s['median']) : ''));
				if ($text !== '' && $w > strlen($text) * 6.2 + 8) {
					$o[] = '<text class="rpt-stint-text" x="' . self::n($x1 + 5) . '" y="' . ($y + self::ROW / 2) . '" dy="0.35em">' . e($text) . '</text>';
				}
				$o[] = '</g>';
			}
			if ($c['out']) {
				$o[] = '<text class="rpt-mark" x="' . self::n($sx($c['total']) + 5) . '" y="' . ($y + self::ROW / 2) . '" dy="0.35em">out</text>';
			}
		}
		$label = 'Stints and stops by race time, ' . $race['class'] . ', in finishing order';
		return '<svg class="rpt-svg rpt-strategy" viewBox="0 0 ' . self::W . ' ' . $height . '" role="img" aria-label="' . e($label) . '">' . implode('', $o) . '</svg>';
	}

	/** "Driver 979-2" stays; "Valentino Mancinelli" becomes "V. Mancinelli" to fit a bar. */
	private static function short(string $name): string {
		$parts = preg_split('/\s+/', trim($name));
		return count($parts) > 1 && !preg_match('/\d/', $name) ? mb_substr($parts[0], 0, 1) . '. ' . end($parts) : $name;
	}

	private static function n(float $v): string {
		return rtrim(rtrim(number_format($v, 1, '.', ''), '0'), '.');
	}
}
