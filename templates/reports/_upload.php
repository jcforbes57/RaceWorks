<?php
/**
 * A session report's upload controls: upload (or replace) the export, choose the session in a file holding several,
 * remove it. The upload is the report's own: the run sheet never reads it.
 *
 * $plan     the run sheet (session)
 * $session  Source::session for it, or null
 * $return   'event' to come back to the event's Data tab
 * $compact  true for a row of the Data tab: just the file picker and button
 */
$return = $return ?? '';
$compact = $compact ?? false;
$action = '/strategy/' . $plan['id'] . '/report';
$own = $session !== null && $session['from'] === 'report';
$fileForm = function (string $label) use ($action, $return, $plan): string {
	return '<form method="post" action="' . e(url($action)) . '" enctype="multipart/form-data" class="rpt-upload">'
		. csrf_field()
		. ($return !== '' ? '<input type="hidden" name="return" value="' . e($return) . '">' : '')
		. '<input type="file" name="csv" accept=".csv,.txt,text/csv" required aria-label="Logger CSV for ' . e($plan['name']) . '">'
		. '<button type="submit" class="btn' . ($label === 'Upload' ? ' btn-primary' : '') . '">' . e($label) . '</button></form>';
};
?>
<?php if (!can('strategy.edit') && ($session === null || $compact)): ?>
	<?php if ($session === null && !$compact): ?><p class="empty">No data uploaded for this session yet.</p><?php endif; ?>
<?php elseif ($compact): ?>
	<?= $fileForm($own ? 'Replace' : 'Upload') ?>
<?php elseif ($session === null): ?>
	<?= $fileForm('Upload') ?>
	<p class="hint">The logger's lap statistics export as CSV: one row per lap, a lap number column, one column per channel. It's kept with this report only: the run sheet's laps don't change.</p>
<?php else: ?>
	<div class="rpt-source">
		<span>Data: <strong><?= e($session['source']) ?></strong>
			<?= $own ? '(uploaded for this report)' : '(the run sheet\'s <a href="' . e(url('/strategy/' . $plan['id'] . '/logger')) . '">Logger data</a>)' ?></span>
		<?php if (!can('strategy.edit')): ?>
		<?php elseif ($own && $session['blocks'] > 1): ?>
			<form method="post" action="<?= e(url($action)) ?>" class="rpt-upload">
				<?= csrf_field() ?>
				<select name="block" data-autosubmit aria-label="Session in this file">
					<?php for ($i = 0; $i < $session['blocks']; $i++): ?><option value="<?= $i ?>"<?= $i === $session['block'] ? ' selected' : '' ?>>Session <?= $i + 1 ?> of <?= $session['blocks'] ?> in the file</option><?php endfor; ?>
				</select>
			</form>
		<?php endif; ?>
		<?php if (can('strategy.edit')): ?>
			<?= $fileForm($own ? 'Replace' : 'Upload a file for the report') ?>
			<?php if ($own): ?><?= post_button($action . '/delete', 'Remove', 'linkish danger', 'Remove this upload from the report?') ?><?php endif; ?>
		<?php endif; ?>
	</div>
<?php endif; ?>
