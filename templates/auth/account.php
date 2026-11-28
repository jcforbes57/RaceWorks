<?php
$err = fn (string $k) => isset($errors[$k]) ? '<div class="field-error">' . e($errors[$k]) . '</div>' : '';
?>
<div class="page-head">
	<div>
		<h1>My account</h1>
		<div class="meta"><?= e($user['email']) ?></div>
	</div>
</div>

<?php if ($forced): ?>
	<p class="notice notice-warn">An admin set a temporary password for you. Choose your own to continue.</p>
<?php endif; ?>

<form method="post" action="<?= e(url('/account')) ?>" class="stack-form narrow">
	<?= csrf_field() ?>
	<div class="field">
		<label for="name">Name</label>
		<input id="name" name="name" required maxlength="120" value="<?= e($user['name']) ?>" autocomplete="name">
		<?= $err('name') ?>
	</div>

	<h2>Change password</h2>
	<?php if (!$forced): ?><p class="hint">Leave these blank to keep your current password.</p><?php endif; ?>
	<div class="field">
		<label for="current_password">Current password</label>
		<input id="current_password" name="current_password" type="password" autocomplete="current-password"<?= $forced ? ' required' : '' ?>>
		<?= $err('current_password') ?>
	</div>
	<div class="field">
		<label for="new_password">New password</label>
		<input id="new_password" name="new_password" type="password" minlength="10" autocomplete="new-password"<?= $forced ? ' required' : '' ?>>
		<div class="help">At least 10 characters. Changing it signs out your other devices.</div>
		<?= $err('new_password') ?>
	</div>
	<div class="field">
		<label for="new_password_confirm">New password again</label>
		<input id="new_password_confirm" name="new_password_confirm" type="password" autocomplete="new-password">
		<?= $err('new_password_confirm') ?>
	</div>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Save</button>
	</div>
</form>
