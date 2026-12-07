<div class="section-head">
	<h2>Track sessions</h2>
	<div class="actions">
		<?php if (can('garage.edit') && $hasEntries): ?><a href="<?= e(url('/sessions/new', ['event_id' => $event['id']])) ?>">+ Log a session</a><?php endif; ?>
	</div>
</div>
<p class="hint">Distances are in each car's odometer unit. Every session adds distance to the car and to each part installed on it at the time. Run sheets add theirs here as laps are entered; log other running (a shakedown, a test day without a run sheet) by hand. Times are <?= e($event['zone']) ?>.</p>

<?php if (!$hasEntries): ?>
	<p class="empty">Enter a car in this event (Overview tab) before logging sessions.</p>
<?php elseif (!$rows): ?>
	<p class="empty">No sessions logged yet.</p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Started</th><th>Car</th><th>Session</th><th class="hide-sm">Layout</th><th class="num">Laps</th><th class="num">Distance</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($rows as $r): ?>
			<tr>
				<td class="nowrap"><?= e(fmt_dt($r['starts_at'], $event['zone'], 'D M j g:i A')) ?></td>
				<td><a href="<?= e(url('/garage/' . $r['asset_id'])) ?>"><?= e($r['nickname']) ?></a></td>
				<td><?= e(ucfirst($r['kind'])) ?><?= $r['name'] ? ' · ' . e($r['name']) : '' ?><?php if (($r['notes'] ?? '') === 'From the run sheet'): ?><span class="sub">from the run sheet</span><?php endif; ?></td>
				<td class="hide-sm"><?= e($r['layout_name']) ?></td>
				<td class="num"><?= e($r['laps']) ?></td>
				<td class="num"><?= e(\RaceWorks\Core\Units::distance($r['km'], \RaceWorks\Odometer::unit($r))) ?><?php if ($r['distance_km_override'] !== null): ?><span class="sub">manual</span><?php endif; ?></td>
				<td class="act"><?php if (can('garage.edit')): ?><a href="<?= e(url('/sessions/' . $r['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>

	<h2>Totals this event</h2>
	<table class="grid">
		<thead><tr><th>Car</th><th class="num">Sessions</th><th class="num">Laps</th><th class="num">Distance</th></tr></thead>
		<tbody>
		<?php foreach ($totals as $assetId => $t): ?>
			<tr><td><?= e($t['nickname']) ?></td><td class="num"><?= e($t['sessions']) ?></td><td class="num"><?= e($t['laps']) ?></td><td class="num"><?= e(\RaceWorks\Core\Units::distance($t['km'], \RaceWorks\Odometer::unit($t))) ?></td></tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
