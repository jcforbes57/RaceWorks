<?php
use RaceWorks\SetupSheet;
?>
<?= page_head($setup['name'], [['Setups', '/setups'], [$setup['nickname'], '/garage/' . $setup['asset_id']]], [
	'after_title' => ' <span class="mode-tag kind-' . e($setup['kind']) . '">' . e(\RaceWorks\Controllers\SetupsController::KIND_LABELS[$setup['kind']] ?? $setup['kind']) . '</span>',
	'meta' => e(fmt_dt($setup['created_at'], null, 'D M j, Y g:i A')) . ($setup['author'] ? ' by ' . e($setup['author']) : '')
		. ($setup['event_name'] ? '<span class="sep">/</span><a href="' . e(url('/events/' . $setup['event_id'])) . '">' . e($setup['event_name']) . '</a>' : '')
		. '<span class="sep">/</span>' . e($setup['template_name']),
	'actions' => ($setup['event_id'] ? '<a class="btn" href="' . e(url('/events/' . $setup['event_id'] . '/setups', ['car' => $setup['asset_id']])) . '">All setups at ' . e($setup['event_name']) . '</a>' : '')
		. '<a class="btn" href="' . e(url('/setups/' . $setup['id'] . '/print')) . '" target="_blank" rel="noopener">Print</a>'
		. (can('setups.edit') ? '<a class="btn btn-primary" href="' . e(url('/setups/new', ['based_on' => $setup['id']])) . '">Make a change</a>' : ''),
]) ?>

<?php if ($setup['conditions']): ?><p class="conditions"><strong>Measured with:</strong> <?= e($setup['conditions']) ?></p><?php endif; ?>
<?php if ($ruleIssues): ?>
	<div class="notice notice-error" role="alert"><strong>Outside the series rules:</strong>
		<ul class="plain"><?php foreach ($ruleIssues as $issue): ?><li><?= e($issue) ?></li><?php endforeach; ?></ul>
	</div>
<?php endif; ?>

<?php if ($parent): ?>
	<div class="section-head">
		<h2>Changes from <?= e($parent['name']) ?></h2>
		<div class="actions"><a href="<?= e(url('/setups/' . $parent['id'])) ?>">Open previous</a></div>
	</div>
	<?php if (!$changes): ?>
		<p class="empty">No values changed (only the name or notes).</p>
	<?php else: ?>
		<table class="grid changes">
			<tbody>
			<?php foreach ($changes as $c): ?>
				<tr>
					<td><?= e($c['label']) ?><?= $c['slot'] !== '' ? ' <span class="mono">' . e($c['slot']) . '</span>' : '' ?><span class="sub"><?= e($c['section']) ?></span></td>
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
<?php endif; ?>

<?php if ($setup['notes']): ?>
	<h2>Notes</h2>
	<div class="prose"><?= rich($setup['notes']) ?></div>
<?php endif; ?>

<h2>Sheet</h2>
<?= partial('setups/_sheet', ['sections' => $sections, 'values' => $values, 'compare' => $parent ? $parentValues : null]) ?>

<?php if ($orphans): ?>
	<h2>Values no longer on the sheet</h2>
	<p class="hint">The template was changed after this setup was saved. These values are kept as they were.</p>
	<dl class="kv">
		<?php foreach ($orphans as $key => $v): ?>
			<dt class="mono"><?= e($key) ?></dt><dd><?= e(is_array($v) ? implode(' · ', array_map(fn ($k, $x) => $k . ' ' . $x, array_keys($v), $v)) : $v) ?></dd>
		<?php endforeach; ?>
	</dl>
<?php endif; ?>

<div class="cols">
	<div>
		<h2>Run in sessions</h2>
		<?php if (!$sessions): ?>
			<p class="empty">No sessions linked yet. Pick this setup when logging a session.</p>
		<?php else: ?>
			<table class="grid"><tbody>
				<?php foreach ($sessions as $s): ?>
					<tr><td class="nowrap"><?= e(fmt_dt($s['starts_at'], null, 'M j g:i A')) ?></td><td><?= e(ucfirst($s['kind'])) ?><?= $s['name'] ? ' · ' . e($s['name']) : '' ?><span class="sub"><?= e($s['event_name']) ?></span></td><td class="num"><?= e($s['laps']) ?> laps</td></tr>
				<?php endforeach; ?>
			</tbody></table>
		<?php endif; ?>
	</div>
	<div>
		<h2>Version history · <?= e($setup['nickname']) ?></h2>
		<table class="grid"><tbody>
			<?php foreach ($history as $h): ?>
				<tr<?= $h['id'] === $setup['id'] ? ' class="current"' : '' ?>>
					<td class="nowrap small"><?= e(fmt_dt($h['created_at'], null, 'M j g:i A')) ?></td>
					<td><?= $h['id'] === $setup['id'] ? '<strong>' . e($h['name']) . '</strong>' : '<a href="' . e(url('/setups/' . $h['id'])) . '">' . e($h['name']) . '</a>' ?><?= $h['kind'] !== 'setup' ? ' <span class="muted small">' . e(\RaceWorks\Controllers\SetupsController::KIND_LABELS[$h['kind']] ?? '') . '</span>' : '' ?><span class="sub"><?= e($h['author']) ?></span></td>
					<td class="act"><?php if ($h['id'] !== $setup['id']): ?><a href="<?= e(url('/setups/' . $setup['id'] . '/compare', ['with' => $h['id']])) ?>">Compare</a><?php endif; ?></td>
				</tr>
			<?php endforeach; ?>
		</tbody></table>
	</div>
</div>
