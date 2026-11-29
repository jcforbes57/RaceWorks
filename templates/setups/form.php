<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/setups')) ?>">Setups</a> / <a href="<?= e(url('/assets/' . $asset['id'])) ?>"><?= e($asset['nickname']) ?></a></div>
		<h1><?= e($title) ?></h1>
		<div class="meta">
			<?php if ($basedOn): ?>Starting from <a href="<?= e(url('/setups/' . $basedOn['id'])) ?>"><?= e($basedOn['name']) ?></a> (<?= e(fmt_dt($basedOn['created_at'], null, 'M j g:i A')) ?>). Saving keeps that version and adds a new one.
			<?php else: ?>Sheet: <?= e($template['name']) ?><?php endif; ?>
		</div>
	</div>
</div>

<?php if (!empty($errors['_form'])): ?><p class="notice notice-warn"><?= e($errors['_form']) ?></p><?php endif; ?>

<?php if (!$basedOn && count($templates) > 1): ?>
	<form method="get" action="<?= e(url('/setups/new')) ?>" class="filters">
		<input type="hidden" name="asset_id" value="<?= e($asset['id']) ?>">
		<select name="template_id" data-autosubmit aria-label="Sheet template">
			<?php foreach ($templates as $id => $label): ?><option value="<?= e($id) ?>"<?= $id === $template['id'] ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
		</select>
	</form>
<?php endif; ?>

<form method="post" action="<?= e(url('/setups/new')) ?>" class="setup-entry">
	<?= csrf_field() ?>
	<?php if ($basedOn): ?><input type="hidden" name="based_on" value="<?= e($basedOn['id']) ?>">
	<?php else: ?><input type="hidden" name="asset_id" value="<?= e($asset['id']) ?>"><input type="hidden" name="template_id" value="<?= e($template['id']) ?>"><?php endif; ?>

	<div class="form-grid">
		<div class="field<?= isset($errors['name']) ? ' has-error' : '' ?>">
			<label for="name">Name <span class="req">*</span></label>
			<input id="name" name="name" maxlength="120" value="<?= e($name) ?>" required placeholder="Qualifying">
			<?php if (isset($errors['name'])): ?><div class="field-error"><?= e($errors['name']) ?></div><?php endif; ?>
		</div>
		<div class="field">
			<label for="kind">Kind</label>
			<select id="kind" name="kind"><?php foreach (\RaceWorks\Controllers\SetupsController::KIND_LABELS as $k => $label): ?><option value="<?= e($k) ?>"<?= $kind === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field wide">
			<label for="conditions">Measured with</label>
			<input id="conditions" name="conditions" maxlength="255" value="<?= e($conditions) ?>" placeholder="No fuel, ARBs disconnected, driver weight in">
		</div>
		<div class="field">
			<label for="event_id">Event</label>
			<select id="event_id" name="event_id"><option value="">—</option><?php foreach ($events as $id => $label): ?><option value="<?= e($id) ?>"<?= $eventId === $id ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
	</div>

	<?= partial('setups/_sheet', ['sections' => $sections, 'values' => $values, 'compare' => $basedOn ? $base : null, 'inputs' => true]) ?>

	<div class="field wide">
		<label for="notes">Why / notes</label>
		<textarea id="notes" name="notes" rows="3" placeholder="Driver reports push mid-corner; softened front bar one hole"><?= e($notes) ?></textarea>
	</div>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary"><?= $basedOn ? 'Save as new version' : 'Save setup' ?></button>
		<a class="btn" href="<?= e(url($basedOn ? '/setups/' . $basedOn['id'] : '/setups')) ?>">Cancel</a>
		<?php if ($basedOn): ?><span class="hint">Changed boxes are outlined as you type.</span><?php endif; ?>
	</div>
</form>
<script>
// Outline any box whose value differs from the setup this change started from.
(function () {
	document.querySelectorAll('.setup-form input').forEach(function (input) {
		var was = input.getAttribute('data-was') || '';
		var mark = function () { input.classList.toggle('is-changed', input.value.trim() !== was); };
		input.addEventListener('input', mark);
	});
})();
</script>
