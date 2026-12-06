<?= page_head('New setup', [['Setups', '/setups']]) ?>
<?php if (!$cars): ?>
	<p class="empty">Add a car to the fleet first.</p>
<?php else: ?>
	<form method="get" action="<?= e(url('/setups/new')) ?>" class="inline-fields">
		<div class="field">
			<label for="asset_id">Which car?</label>
			<select id="asset_id" name="asset_id"><?php foreach ($cars as $id => $label): ?><option value="<?= e($id) ?>"><?= e($label) ?></option><?php endforeach; ?></select>
		</div>
		<div class="field tiny"><button type="submit" class="btn btn-primary">Continue</button></div>
	</form>
<?php endif; ?>
