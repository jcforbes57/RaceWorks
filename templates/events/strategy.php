<div class="section-head">
	<h2>Run sheets</h2>
	<div class="actions">
		<?php if (can('strategy.edit')): ?><a href="<?= e(url('/events/' . $event['id'] . '/weekend')) ?>">Plan the weekend</a> · <a href="<?= e(url('/plans/new', ['event_id' => $event['id']])) ?>">+ New run sheet</a><?php endif; ?>
	</div>
</div>
<p class="hint">One run sheet per session: practice/testing, qualifying or race. Each is a live lap log with fuel, and in race mode the stint and pit strategy. One person enters laps; everyone else watches it update.</p>
<?php if (!$plans): ?>
	<p class="empty">No run sheets yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Run sheet</th><th>Car</th><th>Green flag</th><th class="num">Length</th><th class="num">Laps logged</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($plans as $p): ?>
			<tr>
				<td><a href="<?= e(url('/strategy/' . $p['id'])) ?>"><?= e($p['name']) ?></a><?php $m = $p['mode'] ?? 'race'; ?> <span class="mode-tag mode-<?= e($m) ?>"><?= e(['practice' => 'Practice', 'qualifying' => 'Qualifying', 'race' => 'Race'][$m]) ?></span></td>
				<td><?= $p['nickname'] ? e(($p['race_number'] ? '#' . $p['race_number'] . ' · ' : '') . $p['nickname']) : '' ?></td>
				<td class="nowrap"><?= e(fmt_dt($p['race_start_at'], $event['zone'], 'D M j g:i A')) ?></td>
				<td class="num"><?= e(fmt_ms((int) $p['race_length_ms'], true, 0)) ?></td>
				<td class="num"><?= e($p['lap_rows']) ?></td>
				<td class="act"><?php if (can('strategy.edit')): ?><a href="<?= e(url('/plans/' . $p['id'] . '/edit')) ?>">Settings</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
