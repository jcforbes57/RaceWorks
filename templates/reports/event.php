<?php
/** The event's Data tab: one car's sessions end to end, laps counted through the weekend. */
use RaceWorks\Reports\Builder;

$base = '/events/' . $event['id'] . '/report';
?>
<?php if (!$cars): ?>
	<p class="empty">No logger data at this event yet. Upload a session's export from its run sheet (menu → Data report, or Logger data).</p>
<?php else: ?>
	<div class="rpt-bar">
		<?php if (count($cars) > 1): ?>
			<nav class="rpt-cars" aria-label="Car">
				<?php foreach ($cars as $id => $c): ?>
					<a class="rpt-car<?= $pick['car']['id'] === $id ? ' active' : '' ?>" href="<?= e(url($base, ['car' => $id])) ?>"<?= $pick['car']['id'] === $id ? ' aria-current="page"' : '' ?>><?= e(($c['car']['race_number'] ? '#' . $c['car']['race_number'] . ' ' : '') . $c['car']['nickname']) ?></a>
				<?php endforeach; ?>
			</nav>
		<?php endif; ?>
		<button type="button" class="btn" onclick="window.print()">Print</button>
	</div>
	<table class="grid compact rpt-sessions">
		<thead><tr><th>Session</th><th class="num">Laps</th><th class="num">Fast lap</th><th class="num">On lap</th><th></th></tr></thead>
		<tbody>
			<?php foreach ($report['bands'] as $b): ?>
				<tr>
					<td><?= e($b['name']) ?></td>
					<td class="num"><?= e((string) $b['laps']) ?></td>
					<td class="num"><?= e($b['fast'] ? Builder::format($b['fast']['seconds'], null, true) : '–') ?></td>
					<td class="num"><?= e($b['fast'] ? (string) ($b['fast']['lap'] ?? '') : '') ?></td>
					<td class="act"><?php if ($b['id']): ?><a href="<?= e(url('/strategy/' . $b['id'] . '/report')) ?>">Session report</a><?php endif; ?></td>
				</tr>
			<?php endforeach; ?>
		</tbody>
	</table>
	<p class="hint">Laps are counted through the event; each session is a band on the charts.</p>
	<?= partial('reports/_groups', ['report' => $report, 'layoutRow' => $layoutRow, 'fromPlan' => $pick['plans'][0]['id'] ?? null]) ?>
<?php endif; ?>
