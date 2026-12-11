<?php
/**
 * A Builder report's sections: tiles, charts (with a legend when there is more than one line), corner grids,
 * small multiples for settings, and the lap table. $report, $layoutRow (null when the layout was guessed),
 * $editLayout (where to change the layout), $fromPlan (a run sheet to start a layout from).
 */
use RaceWorks\Reports\Builder;
use RaceWorks\Reports\Chart;

$fmt = fn (?float $v, array $s) => Builder::format($v, $s['decimals'] ?? null, (bool) ($s['lap'] ?? false));
$fastX = $report['fast']['x'] ?? null;
$fastXs = array_flip(Chart::fastMarks($report));
?>
<?php if ($layoutRow === null): ?>
	<p class="notice">This car has no report layout, so this one is guessed from the export's column names.
		<?php if (can('strategy.edit')): ?><a href="<?= e(url('/settings/reports/new', $fromPlan ? ['from' => $fromPlan] : [])) ?>">Make it a layout</a> to rename channels, regroup them and keep your changes.<?php endif; ?></p>
<?php endif; ?>
<?php if ($report['no_reading'] ?? []): ?>
	<p class="hint">Left out as no reading (a sensor reading outside its channel's valid range, which the layout sets): <?= e(implode(', ', array_map(fn ($n) => $n['name'] . ' ' . plural($n['count'], 'lap') . ' (' . ($n['max'] !== null && $n['min'] !== null ? (string) $n['min'] . '–' . (string) $n['max'] : ($n['max'] !== null ? 'over ' . (string) $n['max'] : 'under ' . (string) $n['min'])) . ($n['unit'] !== '' ? ' ' . $n['unit'] : '') . ')', $report['no_reading']))) ?>.</p>
<?php endif; ?>
<?php if ($report['set_aside']): ?>
	<p class="hint">Set aside as timing glitches (under half the session's typical lap): <?= e(implode(', ', array_map(fn ($j) => $j['label'] . ' ' . Builder::format($j['seconds'], null, true) . (($j['name'] ?? $report['lap_time']) !== $report['lap_time'] ? ' (' . $j['name'] . ')' : ''), $report['set_aside']))) ?>.</p>
<?php endif; ?>
<?php if (!$report['groups']): ?>
	<p class="empty">None of the layout's channels are in this export.</p>
<?php endif; ?>

<?php foreach ($report['groups'] as $gi => $g): ?>
	<section class="rpt-group" aria-labelledby="rpt-g<?= $gi ?>">
		<h2 id="rpt-g<?= $gi ?>"><?= e($g['title']) ?></h2>
		<?php if ($g['tiles']): ?>
			<div class="rpt-tiles">
				<?php foreach ($g['tiles'] as $t): ?>
					<div class="rpt-tile">
						<div class="rpt-tile-name"><?= e($t['name']) ?></div>
						<div class="rpt-tile-value"><?= e($fmt($t['value'], $t)) ?><?php if ($t['unit'] !== '' && !$t['lap']): ?> <span class="rpt-unit"><?= e($t['unit']) ?></span><?php endif; ?></div>
						<div class="rpt-tile-sub"><?php if ($t['show'] === 'last' && $t['change'] !== null): ?><?= $t['change'] >= 0 ? '+' : '' ?><?= e($fmt($t['change'], $t)) ?> <?= $report['event'] ? 'this event' : 'this session' ?><?php elseif ($t['at'] !== null): ?><?= $t['show'] === 'max' ? 'Highest' : 'Lowest' ?>, <?= e($t['at']) ?><?php endif; ?></div>
					</div>
				<?php endforeach; ?>
			</div>
		<?php endif; ?>

		<?php foreach ($g['charts'] as $c): ?>
			<figure class="rpt-figure">
				<figcaption>
					<?php if (count($c['series']) > 1): ?>
						<span class="rpt-legend">
							<?php foreach ($c['series'] as $s): ?>
								<span class="rpt-key<?= $s['dashed'] ? ' rpt-key-dashed' : '' ?>" style="--k: var(--rpt-<?= $s['color'] === null ? 'neutral' : (int) $s['color'] ?>)"><?= e($s['name']) ?></span>
							<?php endforeach; ?>
						</span>
					<?php else: ?>
						<span class="rpt-chart-name"><?= e($c['series'][0]['name']) ?></span>
					<?php endif; ?>
					<?php if ($c['unit'] !== '' && $c['unit'] !== 's'): ?><span class="rpt-unit"><?= e($c['unit']) ?></span><?php endif; ?>
				</figcaption>
				<div class="rpt-plot"><?= Chart::svg($c, $report) ?></div>
			</figure>
		<?php endforeach; ?>

		<?php if ($g['steps']): ?>
			<div class="rpt-multiples">
				<?php foreach ($g['steps'] as $c): ?>
					<figure class="rpt-figure rpt-small">
						<figcaption><span class="rpt-chart-name"><?= e($c['title']) ?></span><?php if ($c['unit'] !== ''): ?> <span class="rpt-unit"><?= e($c['unit']) ?></span><?php endif; ?></figcaption>
						<div class="rpt-plot"><?= Chart::svg($c, $report, 130, 380) ?></div>
					</figure>
				<?php endforeach; ?>
			</div>
		<?php endif; ?>

		<?php if ($g['corners']): ?>
			<div class="rpt-corner-sets">
				<?php foreach ($g['corners'] as $set): ?>
					<?php foreach (array_filter(['fast' => $fastX !== null ? 'On the fast lap' : null, 'peak' => 'Peak'] ) as $k => $head): ?>
						<div class="rpt-corners">
							<div class="rpt-corners-head"><?= e($head) ?><?php if ($set['unit'] !== ''): ?> <span class="rpt-unit"><?= e($set['unit']) ?></span><?php endif; ?></div>
							<div class="rpt-corner-grid">
								<?php foreach (['FL', 'FR', 'RL', 'RR'] as $i => $corner): $cell = $set['cells'][$corner] ?? null; ?>
									<div class="rpt-corner" style="--k: var(--rpt-<?= $i ?>)">
										<span class="rpt-corner-name"><?= $corner ?></span>
										<span class="rpt-corner-value"><?= $cell ? e($fmt($cell[$k], $cell)) : '–' ?></span>
										<?php if ($k === 'peak' && $cell && $cell['peak_at'] !== null): ?><span class="rpt-corner-at"><?= e($cell['peak_at']) ?></span><?php endif; ?>
									</div>
								<?php endforeach; ?>
							</div>
						</div>
					<?php endforeach; ?>
				<?php endforeach; ?>
			</div>
		<?php endif; ?>

		<?php if ($g['table']): ?>
			<details class="rpt-laps">
				<summary>Lap table</summary>
				<div class="table-scroll">
					<table class="grid compact">
						<thead><tr><th>Lap</th><?php foreach ($g['table'] as $s): ?><th class="num"><?= e($s['name']) ?><?php if ($s['unit'] !== '' && !$s['lap']): ?> <span class="muted">(<?= e($s['unit']) ?>)</span><?php endif; ?></th><?php endforeach; ?></tr></thead>
						<tbody>
							<?php foreach ($report['xs'] as $x): ?>
								<tr<?= isset($fastXs[$x]) ? ' class="rpt-fast-row"' : '' ?>>
									<th scope="row"><?= e($report['labels'][$x] ?? (string) $x) ?><?= isset($fastXs[$x]) ? ' <span class="rpt-flag">Fast</span>' : '' ?></th>
									<?php foreach ($g['table'] as $s): ?><td class="num"><?= isset($s['values'][$x]) ? e($fmt($s['values'][$x], $s)) : '' ?></td><?php endforeach; ?>
								</tr>
							<?php endforeach; ?>
						</tbody>
					</table>
				</div>
			</details>
		<?php endif; ?>
	</section>
<?php endforeach; ?>

<?php if ($report['unmatched'] || $report['missing']): ?>
	<details class="rpt-mapping">
		<summary>Columns and channels</summary>
		<?php if ($report['unmatched']): ?><p class="hint">In the export but not in the layout: <?= e(implode(', ', $report['unmatched'])) ?>.</p><?php endif; ?>
		<?php if ($report['missing']): ?><p class="hint">In the layout but not in the export: <?= e(implode(', ', $report['missing'])) ?>.</p><?php endif; ?>
		<?php if ($layoutRow && can('strategy.edit')): ?><p class="hint"><a href="<?= e(url('/settings/reports/' . $layoutRow['id'], $fromPlan ? ['sample' => $fromPlan] : [])) ?>">Edit the layout</a></p><?php endif; ?>
	</details>
<?php endif; ?>
<script src="<?= e(asset('js/report-chart.js')) ?>" defer></script>
