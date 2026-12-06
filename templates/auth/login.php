<form method="post" action="<?= e(url('/login')) ?>" data-rw-native class="stack-form login-form">
	<?= csrf_field() ?>
	<input type="hidden" name="next" value="<?= e($next) ?>">
	<?php if ($error): ?><p class="notice notice-error" role="alert"><?= e($error) ?></p><?php endif; ?>
	<div class="field">
		<label for="email">Email</label>
		<input id="email" name="email" type="email" required autofocus autocomplete="username" value="<?= e($email) ?>">
	</div>
	<div class="field">
		<label for="password">Password</label>
		<input id="password" name="password" type="password" required autocomplete="current-password">
	</div>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary btn-block">Sign in</button>
	</div>
</form>
