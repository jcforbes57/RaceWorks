<?php
use RaceWorks\SetupSheet;
?>
<?= page_head('Compare setups', [['Setups', '/setups'], [$newer['nickname'], '/garage/' . $newer['asset_id']], [$newer['name'], '/setups/' . $newer['id']]], [
	'meta' => '<a href="' . e(url('/setups/' . $older['id'])) . '">' . e($older['name']) . '</a> (' . e(fmt_dt($older['created_at'], null, 'M j g:i A')) . ')'
		. ' → <a href="' . e(url('/setups/' . $newer['id'])) . '">' . e($newer['name']) . '</a> (' . e(fmt_dt($newer['created_at'], null, 'M j g:i A')) . ')',
]) ?>
<?php if (!$changes): ?>
	<p class="empty">These two setups have identical values.</p>
<?php else: ?>
	<p class="lead"><?= e(plural(count($changes), 'difference')) ?></p>
	<table class="grid changes">
		<thead><tr><th>Field</th><th class="num">Older</th><th></th><th class="num">Newer</th><th class="num">Diff</th><th></th></tr></thead>
		<tbody>
		<?php $section = null; foreach ($changes as $c): ?>
			<?php if ($c['section'] !== $section): $section = $c['section']; ?><tr class="group"><td colspan="6"><?= e($section) ?></td></tr><?php endif; ?>
			<tr>
				<td><?= e($c['label']) ?><?= $c['slot'] !== '' ? ' <span class="mono">' . e($c['slot']) . '</span>' : '' ?></td>
				<td class="num mono"><?= e($c['from'] === '' ? '—' : $c['from']) ?></td>
				<td class="num">→</td>
				<td class="num mono"><strong><?= e($c['to'] === '' ? '—' : $c['to']) ?></strong></td>
				<td class="num mono delta-cell"><?= e(SetupSheet::formatDelta($c['delta'])) ?></td>
				<td class="muted small"><?= e($c['unit']) ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
