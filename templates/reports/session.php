<?php
/** A session's data report: the header figures, then the layout's sections (reports/_groups). */
use RaceWorks\Reports\Builder;

$planUrl = '/strategy/' . $plan['id'];
$actions = '';
if ($report !== null) {
	$actions .= '<button type="button" class="btn" onclick="window.print()">Print</button>';
	if (can('strategy.edit')) {
		$actions .= ' <a class="btn" href="' . e(url($layoutRow ? '/settings/reports/' . $layoutRow['id'] : '/settings/reports/new', $layoutRow ? ['sample' => $plan['id']] : ['from' => $plan['id']])) . '">Layout</a>';
	}
}
?>
<?= page_head('Data report', [[$event['name'], '/events/' . $event['id'] . '/schedule'], [$plan['name'], $planUrl]], [
	'meta' => e($plan['name']) . ($session ? ' <span class="sep">/</span>' . e($session['source']) . ' <span class="sep">/</span><a href="' . e(url($planUrl . '/logger')) . '">Logger data</a>' : ''),
	'actions' => $actions,
]) ?>

<?php if ($session === null): ?>
	<p class="lead">A report is drawn from the logger's lap statistics for this session: one row per lap, one column per channel.</p>
	<?php if (can('strategy.edit')): ?>
		<form method="post" action="<?= e(url($planUrl . '/logger')) ?>" enctype="multipart/form-data" class="inline-fields">
			<?= csrf_field() ?>
			<input type="hidden" name="return" value="report">
			<div class="field"><label for="csv">Logger CSV</label><input type="file" id="csv" name="csv" accept=".csv,.txt,text/csv" required></div>
			<div class="field tiny"><button type="submit" class="btn btn-primary">Upload</button></div>
		</form>
		<p class="hint">The same import shows on the run sheet's lap table (Logger data).</p>
	<?php else: ?>
		<p class="empty">No logger data for this session yet.</p>
	<?php endif; ?>
<?php elseif (!$session['rows']): ?>
	<p class="empty">The import has no laps. <a href="<?= e(url($planUrl . '/logger')) ?>">Check the logger data</a>.</p>
<?php else: ?>
	<?php
	$fast = $report['fast'];
	$lapFmt = fn (?float $s) => Builder::format($s, null, true);
	?>
	<dl class="rpt-head">
		<div><dt>Car</dt><dd><?= $car ? e(($car['race_number'] ? '#' . $car['race_number'] . ' ' : '') . $car['nickname']) : '–' ?></dd></div>
		<div><dt><?= count($drivers) === 1 ? 'Driver' : 'Drivers' ?></dt><dd><?= $drivers ? e(implode(', ', $drivers)) : '–' ?></dd></div>
		<div><dt>Date</dt><dd><?= e($plan['race_start_at'] ? fmt_date(substr((string) $plan['race_start_at'], 0, 10)) : fmt_date((string) $event['start_date'])) ?></dd></div>
		<div><dt>Session</dt><dd><?= e($plan['name']) ?></dd></div>
		<div><dt>Fast lap</dt><dd class="rpt-big"><?= e($fast ? $lapFmt($fast['seconds']) : '–') ?></dd></div>
		<div><dt>Fast lap #</dt><dd><?= e($fast ? (string) ($fast['lap'] ?? $fast['x']) : '–') ?></dd></div>
		<?php if ($classBest): ?>
			<div><dt>Class best</dt><dd><?= e($lapFmt($classBest['ms'] / 1000)) ?> <span class="muted"><?= e($classBest['by']) ?></span></dd></div>
			<?php if ($fast): ?><div><dt>Gap</dt><dd><?= e('+' . number_format($fast['seconds'] - $classBest['ms'] / 1000, 3)) ?></dd></div><?php endif; ?>
		<?php endif; ?>
	</dl>
	<?php if ($report['lap_time'] === null): ?><p class="hint">No lap time channel in the layout, so there is no fast lap.</p><?php endif; ?>
	<?= partial('reports/_groups', ['report' => $report, 'layoutRow' => $layoutRow, 'fromPlan' => $plan['id']]) ?>
<?php endif; ?>
