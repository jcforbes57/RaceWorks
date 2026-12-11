<?php
/**
 * The event's Data tab: a car's sessions (its run sheets here), each with its data export or an upload for one,
 * then the sessions with data end to end, laps counted through the weekend.
 *
 * $cars Source::eventCars; $pick the car shown; $sessions plan id => Source::session or null; $report or null
 */
use RaceWorks\Reports\Builder;

$base = '/events/' . $event['id'] . '/report';
$bands = $report ? array_column($report['bands'], null, 'id') : [];
?>
<?php if (!$cars): ?>
	<p class="empty">Data reports are per session, and this event has no run sheets yet. Add them on the <a href="<?= e(url('/events/' . $event['id'] . '/schedule')) ?>">Schedule</a> tab, then upload each session's logger export here.</p>
<?php else: ?>
	<div class="rpt-bar no-print">
		<?php if (count($cars) > 1): ?>
			<nav class="rpt-cars" aria-label="Car">
				<?php foreach ($cars as $id => $c): ?>
					<a class="rpt-car<?= $pick['car']['id'] === $id ? ' active' : '' ?>" href="<?= e(url($base, ['car' => $id])) ?>"<?= $pick['car']['id'] === $id ? ' aria-current="page"' : '' ?>><?= e(($c['car']['race_number'] ? '#' . $c['car']['race_number'] . ' ' : '') . $c['car']['nickname']) ?></a>
				<?php endforeach; ?>
			</nav>
		<?php endif; ?>
		<?php if ($report): ?><button type="button" class="btn" onclick="window.print()">Print</button><?php endif; ?>
	</div>
	<table class="grid compact rpt-sessions">
		<thead><tr><th>Session</th><th>Data</th><th class="num">Laps</th><th class="num">Fast lap</th><th class="num">On lap</th><th class="act no-print"></th></tr></thead>
		<tbody>
			<?php foreach ($pick['plans'] as $p): $s = $sessions[$p['id']] ?? null; $b = $bands[$p['id']] ?? null; ?>
				<tr>
					<td><a href="<?= e(url('/strategy/' . $p['id'] . '/report')) ?>"><?= e($p['name']) ?></a></td>
					<td class="muted small"><?= $s ? e($s['source']) . ($s['from'] === 'run sheet' ? ' (run sheet)' : '') : 'none yet' ?></td>
					<td class="num"><?= $b ? e((string) $b['laps']) : '' ?></td>
					<td class="num"><?= e($b && $b['fast'] ? Builder::format($b['fast']['seconds'], null, true) : '') ?></td>
					<td class="num"><?= e($b && $b['fast'] ? (string) ($b['fast']['lap'] ?? '') : '') ?></td>
					<td class="act no-print"><?= partial('reports/_upload', ['plan' => $p, 'session' => $s, 'return' => 'event', 'compact' => true]) ?></td>
				</tr>
			<?php endforeach; ?>
		</tbody>
	</table>
	<?php if ($report): ?>
		<p class="hint">Laps are counted through the event; each session with data is a band on the charts. A session's name opens its own report.</p>
		<?= partial('reports/_groups', ['report' => $report, 'layoutRow' => $layoutRow, 'fromPlan' => array_key_first(array_filter($sessions, fn ($s) => $s !== null && $s['rows']))]) ?>
	<?php else: ?>
		<p class="empty">No data uploaded for these sessions yet. Upload a session's logger export (lap statistics as CSV) above; it's kept with the report, and the run sheet doesn't change.</p>
	<?php endif; ?>
<?php endif; ?>
