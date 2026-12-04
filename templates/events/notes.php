<?php
/**
 * Event notes: issues, suggestions and things learned, written during the
 * event and reviewed at the debrief. The form sits at the top so a note
 * takes seconds to add from a phone in the paddock.
 */
$base = '/events/' . $event['id'];
// Where actions come back to: a path without the site's folder (redirect() adds it).
$q = array_filter(['show' => $filter !== 'all' ? $filter : null, 'kind' => $kind ?: null]);
$here = $base . '/notes' . ($q ? '?' . http_build_query($q) : '');
$canWrite = can('notes.add');
$noteForm = function (?array $n) use ($base, $cars, $sessions, $preset, $here): void {
	$v = $n ?? ['kind' => 'issue', 'body' => '', 'asset_id' => $preset['asset_id'], 'plan_id' => $preset['plan_id']];
	?>
	<form method="post" action="<?= e(url($n ? $base . '/notes/' . $n['id'] : $base . '/notes')) ?>" class="note-form">
		<?= csrf_field() ?>
		<input type="hidden" name="next" value="<?= e($here) ?>">
		<div class="note-form-row">
			<select name="kind" aria-label="Kind">
				<?php foreach (\RaceWorks\Debrief::KINDS as $k => $label): ?><option value="<?= e($k) ?>"<?= $v['kind'] === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
			<?php if ($cars): ?>
			<select name="asset_id" aria-label="Car">
				<option value="">Any car</option>
				<?php foreach ($cars as $id => $label): ?><option value="<?= e($id) ?>"<?= $v['asset_id'] === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
			<?php endif; ?>
			<?php if ($sessions): ?>
			<select name="plan_id" aria-label="Session">
				<option value="">Whole event</option>
				<?php foreach ($sessions as $id => $label): ?><option value="<?= e($id) ?>"<?= $v['plan_id'] === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
			<?php endif; ?>
		</div>
		<textarea name="body" rows="<?= $n ? 4 : 3 ?>" required aria-label="Note" placeholder="What happened, what to change, what we learned…"><?= e($v['body']) ?></textarea>
		<div class="note-form-row">
			<button type="submit" class="btn<?= $n ? '' : ' btn-primary' ?>"><?= $n ? 'Save note' : 'Add note' ?></button>
			<?php if ($n): ?><a href="<?= e(url($here)) ?>">Cancel</a><?php endif; ?>
		</div>
	</form>
	<?php
};
?>
<div class="section-head">
	<h2>Notes</h2>
	<div class="actions"><a href="<?= e(url($base . '/debrief')) ?>">Debrief</a></div>
</div>
<p class="hint">Issues, suggestions and things learned, to review after the event. Tie a note to a car or a session if it's about one. Mark notes reviewed at the debrief.</p>

<?php if ($canWrite): ?>
	<?php $noteForm(null); ?>
<?php endif; ?>

<form method="get" action="<?= e(url($base . '/notes')) ?>" class="filters">
	<select name="show" data-autosubmit aria-label="Show">
		<?php foreach (['all' => 'All notes', 'open' => 'Not reviewed', 'reviewed' => 'Reviewed'] as $k => $label): ?><option value="<?= e($k) ?>"<?= $filter === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<select name="kind" data-autosubmit aria-label="Kind">
		<option value="">Every kind</option>
		<?php foreach (\RaceWorks\Debrief::KINDS as $k => $label): ?><option value="<?= e($k) ?>"<?= $kind === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
	</select>
	<noscript><button type="submit" class="btn btn-small">Filter</button></noscript>
</form>

<?php if (!$notes): ?>
	<p class="empty"><?= $filter !== 'all' || $kind !== '' ? 'No notes match.' : 'No notes yet.' ?></p>
<?php else: ?>
	<?= partial('events/_note_list', ['notes' => $notes, 'event' => $event, 'next' => $here, 'editId' => $editId, 'noteForm' => $noteForm]) ?>
<?php endif; ?>
