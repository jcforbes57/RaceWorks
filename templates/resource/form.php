<?php
/**
 * Generic add/edit page for anything defined in src/Resources.php.
 */
use RaceWorks\Core\Form;

$parentKey = $def['parent']['key'] ?? null;
?>
<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url($cancel)) ?>">&larr; Back</a></div>
		<h1><?= e($title) ?></h1>
	</div>
</div>

<?php if ($errors): ?>
	<p class="notice notice-error" role="alert">Check the highlighted fields.</p>
<?php endif; ?>

<form method="post" action="<?= e(url($action)) ?>" class="resource-form" novalidate<?= \RaceWorks\Core\Form::hasUpload($fields) ? ' enctype="multipart/form-data"' : '' ?>>
	<?= csrf_field() ?>
	<?php if ($parentKey && $parent && $row === null): ?>
		<input type="hidden" name="<?= e($parentKey) ?>" value="<?= e($parent['id']) ?>">
	<?php endif; ?>
	<?= Form::render($fields, $values, $errors, $ctx) ?>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Save</button>
		<a class="btn" href="<?= e(url($cancel)) ?>">Cancel</a>
	</div>
</form>

<?php if ($row !== null && isset($def['below'])): ?>
	<?= ($def['below'])($row) ?>
<?php endif; ?>

<?php if ($row !== null && isset($deleteAction)): ?>
	<div class="danger-zone">
		<?php if (!empty($deleteBlocked)): ?>
			<p class="hint"><?= e($deleteBlocked) ?></p>
		<?php else: ?>
			<?= post_button($deleteAction, 'Delete this ' . $def['label'], 'btn btn-danger', 'Delete this ' . $def['label'] . '? This cannot be undone.') ?>
		<?php endif; ?>
	</div>
<?php endif; ?>
