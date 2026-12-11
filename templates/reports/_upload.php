<?php
/**
 * A session report's uploads: the files it's drawn from in order (a race comes a stint at a time), with the runs in
 * each that are used, their order and remove; and a picker to add more. The uploads are the report's own: the run
 * sheet never reads them.
 *
 * $plan     the run sheet (session)
 * $session  Source::session for it, or null
 * $return   'event' to come back to the event's Data tab
 * $compact  true for a row of the Data tab: just the file picker and button
 */
$return = $return ?? '';
$compact = $compact ?? false;
$action = '/strategy/' . $plan['id'] . '/report';
$uploads = $session['uploads'] ?? [];
$edit = can('strategy.edit');
$hidden = csrf_field() . ($return !== '' ? '<input type="hidden" name="return" value="' . e($return) . '">' : '');
$fileForm = function (string $label, bool $primary) use ($action, $hidden, $plan): string {
	return '<form method="post" action="' . e(url($action)) . '" enctype="multipart/form-data" class="rpt-upload">' . $hidden
		. '<input type="file" name="csv[]" multiple accept=".csv,.txt,text/csv" required aria-label="Logger CSV files for ' . e($plan['name']) . '">'
		. '<button type="submit" class="btn' . ($primary ? ' btn-primary' : '') . '">' . e($label) . '</button></form>';
};
$lapsIn = fn (array $rows) => count(array_filter($rows, fn ($r) => $r['lap'] !== null));
?>
<?php if ($compact): ?>
	<?php if ($edit): ?><?= $fileForm($uploads ? 'Add' : 'Upload', !$uploads) ?><?php endif; ?>
<?php elseif (!$uploads): ?>
	<?php if ($session !== null): ?>
		<p class="rpt-source">Data: <strong><?= e($session['source']) ?></strong> (the run sheet's <a href="<?= e(url('/strategy/' . $plan['id'] . '/logger')) ?>">Logger data</a>)</p>
	<?php elseif (!$edit): ?>
		<p class="empty">No data uploaded for this session yet.</p>
	<?php endif; ?>
	<?php if ($edit): ?>
		<?= $fileForm($session === null ? 'Upload' : 'Upload files for the report', $session === null) ?>
		<p class="hint">The logger's lap statistics export as CSV, one row per lap. A race comes a stint at a time: choose every stint's file at once (they're put in name order), or add them one by one. They're kept with this report only: the run sheet's laps don't change.</p>
	<?php endif; ?>
<?php else: ?>
	<table class="grid compact rpt-files">
		<thead><tr><th class="num">#</th><th>File</th><th class="num">Laps</th><th>Runs in the file</th><?php if ($edit): ?><th class="act no-print"></th><?php endif; ?></tr></thead>
		<tbody>
			<?php foreach ($uploads as $i => $u): ?>
				<tr>
					<td class="num"><?= $i + 1 ?></td>
					<td><?= e($u['source']) ?></td>
					<td class="num"><?= array_sum(array_map(fn ($b) => $lapsIn($u['blocks'][$b]), $u['use'])) ?></td>
					<td>
						<?php if (count($u['blocks']) < 2): ?>
							<span class="muted">one</span>
						<?php elseif ($edit): ?>
							<form method="post" action="<?= e(url($action)) ?>" class="rpt-upload rpt-runs"><?= $hidden ?>
								<input type="hidden" name="runs" value="<?= e($u['id']) ?>">
								<?php foreach ($u['blocks'] as $b => $rows): ?>
									<label><input type="checkbox" name="use[]" value="<?= $b ?>"<?= in_array($b, $u['use'], true) ? ' checked' : '' ?> data-autosubmit> <?= $b + 1 ?> (<?= e(plural($lapsIn($rows), 'lap')) ?>)</label>
								<?php endforeach; ?>
							</form>
						<?php else: ?>
							<?= e(count($u['use']) . ' of ' . count($u['blocks'])) ?>
						<?php endif; ?>
					</td>
					<?php if ($edit): ?>
						<td class="act no-print">
							<?php if ($i > 0): ?><?= post_button($action, '↑', 'linkish', null, ['move' => $u['id'], 'dir' => 'up', 'return' => $return], ['aria-label' => 'Move ' . $u['source'] . ' earlier', 'title' => 'Earlier']) ?><?php endif; ?>
							<?php if ($i < count($uploads) - 1): ?><?= post_button($action, '↓', 'linkish', null, ['move' => $u['id'], 'dir' => 'down', 'return' => $return], ['aria-label' => 'Move ' . $u['source'] . ' later', 'title' => 'Later']) ?><?php endif; ?>
							<?= post_button($action . '/delete', 'Remove', 'linkish danger', 'Remove ' . $u['source'] . ' from the report?', ['upload' => $u['id'], 'return' => $return]) ?>
						</td>
					<?php endif; ?>
				</tr>
			<?php endforeach; ?>
		</tbody>
	</table>
	<?php if ($edit): ?>
		<div class="rpt-source"><?= $fileForm('Add files', false) ?><span class="hint">Another stint, or a file to put back: one with the same name replaces it in its place.</span></div>
	<?php endif; ?>
<?php endif; ?>
