<?php
/** RaceWorks admin: a new team and its first owner (AdminController::newTeam). */
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;

$err = fn (string $k) => isset($errors[$k]) ? '<div class="field-error">' . e($errors[$k]) . '</div>' : '';
?>
<?= page_head('New team', [['Teams', '/admin']], ['eyebrow' => 'RaceWorks admin']) ?>
<?php if (!empty($errors['_form'])): ?><p class="notice notice-error" role="alert"><?= e($errors['_form']) ?></p><?php endif; ?>

<form method="post" class="resource-form">
	<?= csrf_field() ?>
	<h2>Team</h2>
	<p class="hint">It starts with the same part types (tire, brake disc, brake pad) and team doc text as a new install.</p>
	<div class="form-grid">
		<div class="field">
			<label for="team_name">Team name</label>
			<input id="team_name" name="team_name" required maxlength="120" value="<?= e($values['team_name']) ?>">
			<?= $err('team_name') ?>
		</div>
		<div class="field">
			<label for="short_name">Short name</label>
			<input id="short_name" name="short_name" maxlength="20" value="<?= e($values['short_name']) ?>">
			<div class="help">For the team switcher, if the name is long</div>
			<?= $err('short_name') ?>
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
			<?= $err('distance_unit') ?>
		</div>
	</div>

	<h2>Owner</h2>
	<p class="hint">The team manager who will run it. If they already have a RaceWorks account, it's used as it is: same password, and the new team appears in their team switcher. Otherwise an account is made and you'll get a temporary password to give them.</p>
	<div class="form-grid">
		<div class="field">
			<label for="owner_email">Email</label>
			<input id="owner_email" name="owner_email" type="email" required maxlength="190" value="<?= e($values['owner_email']) ?>">
			<?= $err('owner_email') ?>
		</div>
		<div class="field">
			<label for="owner_name">Name</label>
			<input id="owner_name" name="owner_name" maxlength="120" value="<?= e($values['owner_name']) ?>">
			<div class="help">Needed only if they don't have an account yet</div>
			<?= $err('owner_name') ?>
		</div>
	</div>
	<div class="field">
		<label><input type="checkbox" name="add_me" value="1"<?= $values['add_me'] !== '' ? ' checked' : '' ?>> Add me to this team as Admin</label>
		<div class="help">Leave it off for a customer's team: they can add you under Settings → Members if they want help.</div>
	</div>

	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Create team</button>
		<a class="btn" href="<?= e(url('/admin')) ?>">Cancel</a>
	</div>
</form>
