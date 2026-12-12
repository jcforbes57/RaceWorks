<?php
/**
 * The event's Race report tab: a Red Mist session's whole field (Reports\Race). Facts, us against the winner,
 * class results, the strategy chart, gaps, pace, stops and drivers. Hardpoint's race report pages, from timing.
 */
use RaceWorks\Reports\Chart;
use RaceWorks\Reports\Race;
use RaceWorks\Reports\RaceChart;

$base = '/events/' . $event['id'] . '/race';
$pickKey = $pick ? $pick['event'] . ':' . $pick['session'] : null;
$frame = fn (array $xs, string $label) => ['xs' => $xs, 'labels' => array_combine($xs, array_map(fn ($x) => sprintf($label, $x), $xs)) ?: [], 'bands' => [], 'box' => [], 'event' => false, 'fast' => null];
$legend = function (array $series): string {
	$named = array_filter($series, fn ($s) => !$s['muted']);
	usort($named, fn ($a, $b) => $a['color'] <=> $b['color']);
	$html = '<span class="rpt-legend">';
	foreach ($named as $s) {
		$html .= '<span class="rpt-key" style="--k: var(--rpt-' . (int) $s['color'] . ')">' . e($s['name']) . '</span>';
	}
	if (count($named) < count($series)) {
		$html .= '<span class="rpt-key rpt-key-muted" style="--k: var(--rpt-neutral)">Other cars</span>';
	}
	return $html . '</span>';
};
$signed = fn (?int $ms) => Race::duration($ms, true);
?>
<?php if (!$sessions): ?>
	<p class="lead">The race report reads the whole field from Red Mist's timing: every car's laps and pit stops.</p>
	<p class="empty">No Red Mist sessions for this event yet. Add the event's Red Mist link (Edit event → Red Mist event), or time a run sheet from Red Mist. Race Monitor keeps no history RaceWorks can read afterwards, so a Race Monitor-only race can't be reported on.</p>
	<?php return; ?>
<?php endif; ?>

<form method="get" class="inline-fields rpt-bar">
	<div class="field">
		<label for="rs">Session</label>
		<select id="rs" name="s" data-autosubmit>
			<?php foreach ($sessions as $k => $x): ?>
				<option value="<?= e($k) ?>"<?= $k === $pickKey ? ' selected' : '' ?>><?= e($x['name']) ?><?= $x['sheets'] ? ' (run sheet: ' . e(implode(', ', array_keys($x['sheets']))) . ')' : '' ?></option>
			<?php endforeach; ?>
		</select>
	</div>
	<?php if ($race && !$race['empty'] && count($race['classes']) > 1): ?>
		<div class="field">
			<label for="rc">Class</label>
			<select id="rc" name="class" data-autosubmit>
				<?php foreach ($race['classes'] as $cls => $n): ?><option value="<?= e((string) $cls) ?>"<?= (string) $cls === $race['class'] ? ' selected' : '' ?>><?= e((string) $cls) ?> (<?= (int) $n ?> cars)</option><?php endforeach; ?>
			</select>
		</div>
	<?php endif; ?>
	<?php if (isset($minLaps)): ?><input type="hidden" name="laps" value="<?= (int) $minLaps ?>" data-laps-copy><?php endif; ?>
	<noscript><div class="field tiny"><button class="btn" type="submit">Show</button></div></noscript>
	<div class="field tiny"><button type="button" class="btn" onclick="window.print()">Print</button></div>
</form>

<?php if ($race === null): ?>
	<p class="empty">Red Mist has no lap data for this session, or couldn't be reached. Try again later.</p>
	<?php return; ?>
<?php endif; ?>
<?php if ($race['empty']): ?>
	<p class="empty">No laps in this session yet.</p>
	<?php return; ?>
<?php endif; ?>
<?php if ($final === false): ?><p class="hint">Red Mist hasn't marked this session finished: this is the field so far, read again each minute.</p><?php endif; ?>
<?php if ($ours === null): ?><p class="hint">None of our cars' numbers at this event are in this session, so there's no "us" to compare.</p><?php endif; ?>

<?php $f = $race['facts']; ?>
<section class="rpt-group">
	<h2>The race</h2>
	<div class="rpt-tiles">
		<div class="rpt-tile"><div class="rpt-tile-name">Race time</div><div class="rpt-tile-value"><?= e(Race::duration($f['length'])) ?></div><div class="rpt-tile-sub"><?= (int) $f['winnerLaps'] ?> laps for the <?= e($race['class']) ?> winner</div></div>
		<div class="rpt-tile"><div class="rpt-tile-name">Cautions</div><div class="rpt-tile-value"><?= (int) $f['cautions'] ?></div><div class="rpt-tile-sub"><?= e(Race::duration($f['cautionMs'])) ?>, <?= (int) round($f['cautionShare'] * 100) ?>% of the race<?= $f['reds'] ? ', ' . (int) $f['reds'] . ' red' : '' ?></div></div>
		<div class="rpt-tile"><div class="rpt-tile-name"><?= e($race['class']) ?> cars</div><div class="rpt-tile-value"><?= (int) $f['classCars'] ?></div><div class="rpt-tile-sub"><?= (int) $f['finished'] ?> running at the end, of <?= (int) $f['cars'] ?> in the race</div></div>
		<div class="rpt-tile"><div class="rpt-tile-name">Class lead changes</div><div class="rpt-tile-value"><?= (int) $f['leadChanges'] ?></div><div class="rpt-tile-sub">at the line, lap by lap</div></div>
		<div class="rpt-tile"><div class="rpt-tile-name">Stops in class</div><div class="rpt-tile-value"><?= (int) $f['stops'] ?></div><div class="rpt-tile-sub"><?= $f['classCars'] ? number_format($f['stops'] / $f['classCars'], 1) : '–' ?> a car</div></div>
	</div>
</section>

<?php if ($race['compare']): $c = $race['compare']; $usWon = $c['us']['pos'] === 1; ?>
	<section class="rpt-group">
		<h2><?= $usWon ? 'Our win against #' . e($c['them']['n']) : 'Us against the winner, #' . e($c['them']['n']) ?></h2>
		<p class="rpt-verdict">
			At lap <?= (int) $c['lap'] ?>, the last lap we both completed, #<?= e($c['us']['n']) ?> was <strong><?= e(Race::duration(abs($c['gap']))) ?> <?= $c['gap'] >= 0 ? 'behind' : 'ahead' ?></strong>.
			<?php if ($c['lapsDown'] > 0): ?>We finished <?= (int) $c['lapsDown'] ?> lap<?= $c['lapsDown'] === 1 ? '' : 's' ?> down<?= $c['us']['out'] ? ', out before the end' : '' ?>.<?php endif; ?>
		</p>
		<table class="grid compact rpt-compare">
			<thead><tr><th>Where the time went (estimate)</th><th class="num">#<?= e($c['us']['n']) ?></th><th class="num">#<?= e($c['them']['n']) ?></th><th class="num">Time</th></tr></thead>
			<tbody>
				<tr><td>Green-flag pace: median green lap, × our <?= (int) $c['greenLaps'] ?> green laps</td><td class="num"><?= e(Race::lap($c['us']['median'])) ?></td><td class="num"><?= e(Race::lap($c['them']['median'])) ?></td><td class="num"><?= e($signed($c['pace'])) ?></td></tr>
				<tr><td>Stops: their laps against what the class lapped at the time</td><td class="num"><?= (int) $c['ourStops'] ?> (<?= (int) $c['ourCaution'] ?> under caution)</td><td class="num"><?= (int) $c['theirStops'] ?> (<?= (int) $c['theirCaution'] ?> under caution)</td><td class="num"><?= e($signed($c['stops'])) ?></td></tr>
				<tr><td>Everything else: cautions' timing, traffic, restarts</td><td></td><td></td><td class="num"><?= e($signed($c['rest'])) ?></td></tr>
			</tbody>
			<tfoot><tr><th>Gap at lap <?= (int) $c['lap'] ?></th><td></td><td></td><th class="num"><?= e($signed($c['gap'])) ?></th></tr></tfoot>
		</table>
		<p class="hint">Positive is time we lost. Pace is the difference in median green laps (out, in and caution laps left out), times our green laps. A stop's cost is its laps' time over what the rest of the class was lapping in the same minute, so a stop under caution costs less: everyone was slow. What's left is everything those two don't explain.</p>
	</section>
<?php endif; ?>

<section class="rpt-group">
	<h2><?= e($race['class']) ?> results</h2>
	<div class="table-scroll">
		<table class="grid compact rpt-results">
			<thead><tr><th class="num">P</th><th>#</th><th>Drivers</th><th class="num">Laps</th><th class="num">Gap</th><th class="num">Best lap</th><th class="num">Median green</th><th class="num">Stops</th><th class="num">Pit lane</th><th class="num">Stop cost</th><th class="num">Longest stint</th><th class="num">Led</th></tr></thead>
			<tbody>
				<?php foreach ($race['cars'] as $c): ?>
					<tr<?= $c['ours'] ? ' class="rpt-ours-row"' : '' ?>>
						<td class="num"><?= (int) $c['pos'] ?></td>
						<td><?= e($c['n']) ?><?= $c['out'] ? ' <span class="rpt-flag">Out</span>' : '' ?></td>
						<td class="small"><?= e(implode(', ', $c['driverNames'])) ?></td>
						<td class="num"><?= (int) $c['laps'] ?></td>
						<td class="num"><?= e($c['gap'] ?? '–') ?></td>
						<td class="num"><?= e(Race::lap($c['best'])) ?><?= $c['bestLap'] ? ' <span class="muted">L' . (int) $c['bestLap'] . '</span>' : '' ?></td>
						<td class="num"><?= e(Race::lap($c['median'])) ?></td>
						<td class="num"><?= count($c['stops']) ?><?= $c['cautionStops'] ? ' <span class="muted">(' . (int) $c['cautionStops'] . ' Y)</span>' : '' ?></td>
						<td class="num"><?= e(Race::duration($c['laneMs'])) ?></td>
						<td class="num"><?= e(Race::duration($c['stopCost'])) ?></td>
						<td class="num"><?= (int) $c['longestStint'] ?> laps</td>
						<td class="num"><?= (int) $c['led'] ?: '' ?></td>
					</tr>
				<?php endforeach; ?>
			</tbody>
		</table>
	</div>
	<p class="hint">Order is laps, then who completed them first: penalties applied after the race aren't in Red Mist's laps. (Y): stops under caution. Pit lane: entry to exit, from Red Mist's pit report<?= $hasPits ? '' : ' (none for this session)' ?>.</p>
</section>

<section class="rpt-group">
	<h2>Strategy</h2>
	<figure class="rpt-figure">
		<figcaption><?= $legend($race['gaps']['series']) ?><span class="rpt-key rpt-key-caution">Caution</span></figcaption>
		<div class="table-scroll"><?= RaceChart::strategy($race) ?></div>
	</figure>
	<p class="hint">Each bar is a stint; the gaps between are stops. A stop inside a yellow band was made under caution. Hover a bar for its driver, laps and median green lap.</p>
</section>

<section class="rpt-group">
	<h2>Gap to the winner</h2>
	<figure class="rpt-figure">
		<figcaption><?= $legend($race['gaps']['series']) ?><span class="rpt-unit">seconds behind the class winner, by lap (below zero: ahead)</span></figcaption>
		<div class="rpt-plot"><?= Chart::svg(['title' => 'Gap to the winner', 'unit' => 's', 'steps' => false, 'cap' => $race['gaps']['cap'], 'series' => $race['gaps']['series']], $frame($race['gaps']['xs'], 'Lap %d'), 280) ?></div>
	</figure>
</section>

<section class="rpt-group">
	<h2>Pace</h2>
	<figure class="rpt-figure">
		<figcaption><?= $legend($race['pace']['series']) ?><span class="rpt-unit">average of each car's N fastest green laps</span></figcaption>
		<div class="rpt-plot"><?= Chart::svg(['title' => 'Average of the fastest green laps', 'unit' => '', 'steps' => false, 'cap' => $race['pace']['cap'], 'series' => $race['pace']['series']], $frame($race['pace']['xs'], 'Fastest %d'), 260) ?></div>
	</figure>
	<p class="hint">A flat line is a car that could do its best lap again and again; one that climbs early had a few quick laps and a slower race pace. Click a column's heading to rank the cars by it; click again to reverse.</p>
	<?php $byPace = $race['cars']; usort($byPace, fn ($a, $b) => [$a['best10'] === null, $a['best10']] <=> [$b['best10'] === null, $b['best10']]); ?>
	<div class="table-scroll">
		<table class="grid compact" data-sortable id="rpt-pace">
			<?php // Sortable (report-chart.js): a header with data-sort sorts by its cells' data-v, best first (data-better: lowest or highest), again to reverse; Rank follows the column sorted on. ?>
			<thead><tr><th class="num" data-rank title="Rank by the column the table is sorted on">Rank</th><th data-sort="text">#</th><th class="num" data-sort="num" data-better="low">Best lap</th><th class="num" data-sort="num" data-better="low" aria-sort="ascending">Best 10 average</th><th class="num" data-sort="num" data-better="low">Best 20% average</th><th class="num" data-sort="num" data-better="low">Median green</th><th class="num" data-sort="num" data-better="high">Green laps</th></tr></thead>
			<tbody>
				<?php foreach ($byPace as $i => $c): ?>
					<tr<?= $c['ours'] ? ' class="rpt-ours-row"' : '' ?>><td class="num"><?= $i + 1 ?></td><td data-v="<?= e($c['n']) ?>"><?= e($c['n']) ?> <span class="muted">P<?= (int) $c['pos'] ?></span></td><?php foreach (['best', 'best10', 'best20', 'median'] as $k): ?><td class="num" data-v="<?= e($c[$k] ?? '') ?>"><?= e(Race::lap($c[$k])) ?></td><?php endforeach; ?><td class="num" data-v="<?= (int) $c['greenLaps'] ?>"><?= (int) $c['greenLaps'] ?></td></tr>
				<?php endforeach; ?>
			</tbody>
		</table>
	</div>
</section>

<section class="rpt-group">
	<h2>Pit stops</h2>
	<?php $pits = $race['pits']; ?>
	<?php if ($pits['cars']): ?>
		<figure class="rpt-figure">
			<figcaption><span class="rpt-legend">
				<?php foreach ($pits['cars'] as $c): ?><span class="rpt-key rpt-key-dot" style="--k: var(--rpt-<?= (int) $c['color'] ?>)">#<?= e($c['n']) ?><?= $c['ours'] ? ' (us)' : '' ?></span><?php endforeach; ?>
				<span class="rpt-key rpt-key-dot">driver change</span><span class="rpt-key rpt-key-ring">no change</span><span class="rpt-key rpt-key-tick">car's median</span><span class="rpt-key rpt-key-class">class median</span>
			</span><span class="rpt-unit">time in the pit lane, each stop</span></figcaption>
			<div class="table-scroll"><?= RaceChart::pitStops($pits) ?></div>
		</figure>
		<div class="table-scroll">
			<table class="grid compact rpt-pit-line">
				<thead><tr><th>Car</th><th class="num">Median</th><th class="num">In the lane</th>
					<?php foreach ($pits['windows'] as $w): ?><th class="num"><?= e('L' . $w['from'] . ($w['to'] > $w['from'] ? '–' . $w['to'] : '')) ?></th><?php endforeach; ?></tr></thead>
				<tbody>
					<?php foreach ($pits['cars'] as $c): ?>
						<tr<?= $c['ours'] ? ' class="rpt-ours-row"' : '' ?>>
							<td><span class="rpt-key rpt-key-dot" style="--k: var(--rpt-<?= (int) $c['color'] ?>)">P<?= (int) $c['pos'] ?> #<?= e($c['n']) ?></span></td>
							<td class="num"><?= e(Race::duration($c['laneMedian'])) ?></td>
							<td class="num"><?= e(Race::duration($c['laneTotal'])) ?></td>
							<?php foreach ($pits['windows'] as $wi => $w): ?>
								<td class="num"><?php foreach ($c['byWindow'][$wi] ?? [] as $s): $lane = $s['pitLane']; ?>
									<span class="rpt-pit-cell<?= $s['caution'] ? ' rpt-stop-caution' : '' ?>" title="<?= e('Lap ' . $s['lap'] . ', cost ' . Race::duration((int) $s['cost']) . ($s['caution'] ? ', under caution' : ', under green') . ($s['swap'] ? ', driver change' . (!empty($s['driverAfter']) ? ' to ' . $s['driverAfter'] : '') : '') . ($lane === null && ($s['lane'] ?? 0) > 0 ? ', pit lane time ' . Race::duration((int) $s['lane']) . ' left out: too short to be real' : '')) ?>"><?= $w['to'] > $w['from'] ? '<span class="muted">L' . (int) $s['lap'] . '</span> ' : '' ?><b><?= e(Race::duration($lane)) ?></b><?= $s['swap'] ? ' ⇄' : '' ?><?php if ($lane !== null && $w['median'] !== null && $w['stops'] >= Race::PIT_ROUND_MIN): ?> <span class="muted"><?= e(Race::duration($lane - $w['median'], true)) ?></span><?php endif; ?></span>
								<?php endforeach; ?></td>
							<?php endforeach; ?>
						</tr>
					<?php endforeach; ?>
					<tr class="rpt-pit-class-row">
						<td>Class median</td><td class="num"><?= e(Race::duration($pits['classMedian'])) ?></td><td></td>
						<?php foreach ($pits['windows'] as $w): ?><td class="num" title="<?= e(plural($w['stops'], 'stop') . ' in the class with a pit lane time') ?>"><?= e(Race::duration($w['stops'] >= Race::PIT_ROUND_MIN ? $w['median'] : null)) ?></td><?php endforeach; ?>
					</tr>
				</tbody>
			</table>
		</div>
		<p class="hint">Each column is a round of stops (laps close together), so a stop is set against others made at the same time: under the same caution, or the same green-flag window. Bold: time in the pit lane; grey: against the class median for that round (below zero: quicker; shown when at least <?= Race::PIT_ROUND_MIN ?> of the class stopped in it). ⇄: driver change; yellow: under caution. Hover a stop for its cost against racing on. A stop off the chart's end is one held in the lane (a red flag). A pit lane time under <?= e(Race::duration($pits['floor'])) ?> is a timing error, not a stop, and is left out (– in its place; hover for the time).</p>
	<?php endif; ?>
	<details class="rpt-laps">
	<summary>Every car's stops (<?= count($race['cars']) ?> in <?= e($race['class']) ?>)</summary>
	<div class="table-scroll">
		<table class="grid compact rpt-stops">
			<thead><tr><th class="num">P</th><th>#</th><th class="num">Stops</th><th>Each stop: lap, pit lane time, cost</th></tr></thead>
			<tbody>
				<?php foreach ($race['cars'] as $c): ?>
					<tr<?= $c['ours'] ? ' class="rpt-ours-row"' : '' ?>>
						<td class="num"><?= (int) $c['pos'] ?></td><td><?= e($c['n']) ?></td><td class="num"><?= count($c['stops']) ?></td>
						<td><?php foreach ($c['stops'] as $s): ?><span class="rpt-stop<?= $s['caution'] ? ' rpt-stop-caution' : '' ?>" title="<?= e('Lap ' . $s['lap'] . ($s['caution'] ? ', under caution' : ', under green') . ($s['swap'] ? ', driver change to ' . ($s['driverAfter'] ?? '?') : '')) ?>">L<?= (int) $s['lap'] ?> <b><?= e(Race::duration($s['lane'] ?? null)) ?></b> <span class="muted"><?= e(Race::duration($s['cost'])) ?></span><?= $s['caution'] ? ' Y' : '' ?><?= $s['swap'] ? ' ⇄' : '' ?></span><?php endforeach; ?></td>
					</tr>
				<?php endforeach; ?>
			</tbody>
		</table>
	</div>
	<p class="hint">Bold: time in the pit lane (Red Mist's pit report). Grey: what the stop cost against the class lapping at the time. Y: under caution. ⇄: driver change.</p>
	</details>
</section>

<section class="rpt-group">
	<h2>Drivers</h2>
	<?php
	$minLaps ??= \RaceWorks\Controllers\EventsController::DRIVER_MIN_LAPS;
	$shown = count(array_filter($race['drivers'], fn ($d) => $d['laps'] >= $minLaps));
	?>
	<form method="get" class="inline-fields rpt-bar rpt-driver-filter">
		<input type="hidden" name="s" value="<?= e((string) $pickKey) ?>">
		<input type="hidden" name="class" value="<?= e($race['class']) ?>">
		<label class="rpt-min-laps">Filter by drivers who did at least <input type="number" name="laps" min="0" max="9999" step="1" value="<?= (int) $minLaps ?>" data-min-laps="rpt-drivers" inputmode="numeric"> laps</label>
		<noscript><button class="btn" type="submit">Apply</button></noscript>
	</form>
	<p class="hint print-only" data-print-of="rpt-drivers"><?= $shown ?> of <?= count($race['drivers']) ?> drivers: those with at least <?= (int) $minLaps ?> laps.</p>
	<details class="rpt-laps"<?= $shown <= 30 ? ' open' : '' ?>>
		<summary><span data-shown-of="rpt-drivers"><?= $shown ?> of <?= count($race['drivers']) ?></span> drivers in <?= e($race['class']) ?>, fastest median green lap first</summary>
		<div class="table-scroll">
			<table class="grid compact" id="rpt-drivers">
				<thead><tr><th>Driver</th><th>#</th><th class="num">Laps</th><th class="num">In the car</th><th class="num">Best</th><th class="num">Median green</th><th class="num">Green laps</th></tr></thead>
				<tbody>
					<?php foreach ($race['drivers'] as $d): ?>
						<tr data-laps="<?= (int) $d['laps'] ?>"<?= $d['ours'] ? ' class="rpt-ours-row"' : '' ?><?= $d['laps'] < $minLaps ? ' hidden' : '' ?>><td><?= e($d['name']) ?></td><td><?= e($d['car']) ?></td><td class="num"><?= (int) $d['laps'] ?></td><td class="num"><?= e(Race::duration($d['ms'])) ?></td><td class="num"><?= e(Race::lap($d['best'])) ?></td><td class="num"><?= e(Race::lap($d['median'])) ?></td><td class="num"><?= (int) $d['greenLaps'] ?></td></tr>
					<?php endforeach; ?>
				</tbody>
			</table>
		</div>
		<p class="empty" data-none-for="rpt-drivers"<?= $shown ? ' hidden' : '' ?>>No driver did that many laps.</p>
	</details>
</section>
<script src="<?= e(asset('js/report-chart.js')) ?>" defer></script>
