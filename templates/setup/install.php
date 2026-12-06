<?php
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;

$err = fn (string $k) => isset($errors[$k]) ? '<div class="field-error">' . e($errors[$k]) . '</div>' : '';
?>
<h1>Create your team</h1>
<p class="lead">This creates the database tables, your team and your owner account.</p>

<?php if (!empty($errors['_form'])): ?><p class="notice notice-error"><?= e($errors['_form']) ?></p><?php endif; ?>

<form method="post" action="<?= e(url('/setup')) ?>" data-rw-native class="stack-form">
	<?= csrf_field() ?>
	<div class="field">
		<label for="setup_code">Setup code</label>
		<input id="setup_code" name="setup_code" required autocomplete="off" inputmode="text" maxlength="6">
		<div class="help">The last 6 characters of <code>app_key</code> in config/config.php. Proves you control the server.</div>
		<?= $err('setup_code') ?>
	</div>

	<h2>Team</h2>
	<div class="field">
		<label for="team_name">Team name</label>
		<input id="team_name" name="team_name" required maxlength="120" value="<?= e($values['team_name']) ?>" placeholder="Black Forest Racing">
		<?= $err('team_name') ?>
	</div>
	<div class="field">
		<label for="timezone">Home time zone</label>
		<select id="timezone" name="timezone">
			<?php foreach (Time::zoneOptions() as $id => $label): ?>
				<option value="<?= e($id) ?>"<?= $id === $values['timezone'] ? ' selected' : '' ?>><?= e($label) ?></option>
			<?php endforeach; ?>
		</select>
		<?= $err('timezone') ?>
	</div>
	<div class="field">
		<label for="distance_unit">Distances in</label>
		<select id="distance_unit" name="distance_unit">
			<?php foreach (Units::DISTANCE as $id => $label): ?>
				<option value="<?= e($id) ?>"<?= $id === $values['distance_unit'] ? ' selected' : '' ?>><?= e($label) ?></option>
			<?php endforeach; ?>
		</select>
	</div>

	<h2>Your account</h2>
	<div class="field">
		<label for="name">Your name</label>
		<input id="name" name="name" required maxlength="120" value="<?= e($values['name']) ?>" autocomplete="name">
		<?= $err('name') ?>
	</div>
	<div class="field">
		<label for="email">Email</label>
		<input id="email" name="email" type="email" required maxlength="190" value="<?= e($values['email']) ?>" autocomplete="email">
		<?= $err('email') ?>
	</div>
	<div class="field">
		<label for="password">Password</label>
		<input id="password" name="password" type="password" required minlength="10" autocomplete="new-password">
		<div class="help">At least 10 characters.</div>
		<?= $err('password') ?>
	</div>
	<div class="field">
		<label for="password_confirm">Password again</label>
		<input id="password_confirm" name="password_confirm" type="password" required autocomplete="new-password">
		<?= $err('password_confirm') ?>
	</div>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Create team</button>
	</div>
</form>

<h2>Server check</h2>
<?= partial('setup/_checks', ['checks' => $checks]) ?>
<?php if ($pending): ?>
	<p class="hint">Database updates to apply: <?= e(implode(', ', $pending)) ?></p>
<?php endif; ?>
