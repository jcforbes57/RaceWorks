<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/garage')) ?>">&larr; Garage</a></div>
		<h1>Add parts</h1>
		<div class="meta">Several parts of one type at once, e.g. a new set of four tires</div>
	</div>
</div>
<?php if ($errors): ?><p class="notice notice-error" role="alert">Check the highlighted fields.</p><?php endif; ?>
<form method="post" action="<?= e(url('/garage/bulk')) ?>" class="resource-form">
	<?= csrf_field() ?>
	<?= \RaceWorks\Core\Form::render($fields, $values, $errors, form_ctx()) ?>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Add parts</button>
		<a class="btn" href="<?= e(url('/garage')) ?>">Cancel</a>
	</div>
</form>
<script type="application/json" id="naming-boot"><?= json_encode($naming ?? [], JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?></script>
<script src="<?= e(asset('js/garage-bulk.js')) ?>" defer></script>
<p class="hint">One part at a time, with every field: <a href="<?= e(url('/parts/new')) ?>">add a single part</a>.</p>
