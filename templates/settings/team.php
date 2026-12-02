<?= partial('settings/_tabs', ['title' => $title, 'active' => 'team']) ?>
<form method="post" action="<?= e(url('/settings')) ?>" class="resource-form" enctype="multipart/form-data">
	<?= csrf_field() ?>
	<?= \RaceWorks\Core\Form::render($fields, $values, $errors, form_ctx()) ?>
	<p class="hint">Units only change how numbers are shown and typed. Stored values don't change, so switching back and forth is safe.</p>
	<div class="form-actions"><button type="submit" class="btn btn-primary">Save</button></div>
</form>
