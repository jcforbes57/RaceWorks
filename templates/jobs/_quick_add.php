<?php
/**
 * "Add jobs, one per line": on a list ($people for its "For" picker) and on a
 * job's edit page as sub-jobs ($parentId, $back).
 * $listId, $label, $placeholder, $id (the textarea's id); optional
 * $parentId, $back, $people.
 */
$parentId = $parentId ?? null;
$back = $back ?? null;
$people = $people ?? null;
?>
<form method="post" action="<?= e(url('/job-lists/' . $listId . '/add')) ?>" class="inline-fields quick-add">
	<?= csrf_field() ?>
	<?php if ($parentId !== null): ?><input type="hidden" name="parent_id" value="<?= e($parentId) ?>"><?php endif; ?>
	<?php if ($back !== null): ?><input type="hidden" name="back" value="<?= e($back) ?>"><?php endif; ?>
	<div class="field">
		<label for="<?= e($id) ?>"><?= e($label) ?></label>
		<textarea id="<?= e($id) ?>" name="title" rows="2" placeholder="<?= e($placeholder) ?>" required></textarea>
	</div>
	<?php if ($people !== null): ?>
		<div class="field field-who">
			<label for="<?= e($id) ?>-who">For</label>
			<select id="<?= e($id) ?>-who" name="assignee_person_id"><option value="">Anyone</option><?php foreach ($people as $pid => $plabel): ?><option value="<?= e($pid) ?>"><?= e($plabel) ?></option><?php endforeach; ?></select>
		</div>
	<?php endif; ?>
	<div class="field tiny"><button type="submit" class="btn">Add</button></div>
</form>
