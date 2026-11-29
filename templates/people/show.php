<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/people')) ?>">People</a></div>
		<h1><?= e(person_name($person)) ?><?php if (!$person['is_active']): ?> <span class="st st-retired">inactive</span><?php endif; ?></h1>
		<div class="meta"><?= e(implode(' · ', array_filter([$person['primary_role'], $person['secondary_role']]))) ?></div>
	</div>
	<div class="actions">
		<?php if (can('core.edit')): ?><a class="btn" href="<?= e(url('/people/' . $person['id'] . '/edit')) ?>">Edit</a><?php endif; ?>
	</div>
</div>

<div class="cols">
	<div>
		<h2>Contact</h2>
		<dl class="kv">
			<dt>Phone</dt><dd><?php if ($person['phone']): ?><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $person['phone'])) ?>"><?= e($person['phone']) ?></a><?php else: ?><span class="muted">—</span><?php endif; ?></dd>
			<dt>Email</dt><dd><?php if ($person['email']): ?><a href="mailto:<?= e($person['email']) ?>"><?= e($person['email']) ?></a><?php else: ?><span class="muted">—</span><?php endif; ?></dd>
			<dt>Is</dt><dd><?= e(implode(', ', array_filter([$person['is_crew'] ? 'Crew' : null, $person['is_driver'] ? 'Driver' : null, $person['is_client'] ? 'Client' : null])) ?: '—') ?></dd>
			<?php if ($account): ?><dt>RaceWorks login</dt><dd><?= e($account['email']) ?> <span class="muted">· <?= e($account['role']) ?></span></dd><?php endif; ?>
		</dl>

		<?php if (can('team.manage')): ?>
			<h2>RaceWorks login</h2>
			<?php if ($account): ?>
				<p><?= e($account['email']) ?> · <?= e(\RaceWorks\Core\Perm::ROLES[$account['role']] ?? $account['role']) ?>
					<span class="muted small"> · last sign-in <?= e($account['last_login_at'] ? fmt_dt($account['last_login_at'], null, 'M j') : 'never') ?></span></p>
				<p class="small"><a href="<?= e(url('/settings/members')) ?>">Change role or reset password</a></p>
			<?php else: ?>
				<p class="hint">Give <?= e($person['first_name']) ?> a login so they can sign in. They'll get a temporary password to change on first sign-in. Engineer or Team manager can edit events, cars and people; Crew can do garage work; Viewer can only look.</p>
				<form method="post" action="<?= e(url('/settings/members')) ?>" class="inline-fields">
					<?= csrf_field() ?>
					<input type="hidden" name="person_id" value="<?= e($person['id']) ?>">
					<input type="hidden" name="name" value="<?= e(person_name($person)) ?>">
					<div class="field">
						<label for="login-email">Email</label>
						<input id="login-email" name="email" type="email" required maxlength="190" value="<?= e($person['email']) ?>">
					</div>
					<div class="field tiny">
						<label for="login-role">Role</label>
						<select id="login-role" name="role">
							<?php foreach (\RaceWorks\Core\Perm::ROLES as $key => $label): ?>
								<?php if ($key === 'owner' && \RaceWorks\Core\Auth::role() !== 'owner') { continue; } ?>
								<option value="<?= e($key) ?>"<?= $key === ($person['is_crew'] ? 'crew' : 'viewer') ? ' selected' : '' ?>><?= e($label) ?></option>
							<?php endforeach; ?>
						</select>
					</div>
					<div class="field tiny"><button type="submit" class="btn btn-primary">Create login</button></div>
				</form>
			<?php endif; ?>
		<?php endif; ?>

		<h2>Preferences</h2>
		<dl class="kv">
			<dt>Snacks</dt><dd><?= e($person['fav_snacks'] ?: '—') ?></dd>
			<dt>Drinks</dt><dd><?= e($person['fav_drinks'] ?: '—') ?></dd>
			<dt>Coffee</dt><dd><?= e($person['coffee'] ? ucfirst($person['coffee']) : '—') ?></dd>
			<dt>Shirt size</dt><dd><?= e($person['shirt_size'] ?: '—') ?></dd>
			<dt>Favorite driver</dt><dd><?= $related['fav_driver'] ? '<a href="' . e(url('/people/' . $related['fav_driver']['id'])) . '">' . e(person_name($related['fav_driver'])) . '</a>' : '—' ?></dd>
			<dt>Roommate</dt><dd><?= $related['roommate'] ? '<a href="' . e(url('/people/' . $related['roommate']['id'])) . '">' . e(person_name($related['roommate'])) . '</a>' : '—' ?></dd>
		</dl>
		<?php if ($person['notes']): ?><h2>Notes</h2><div class="prose"><?= rich($person['notes']) ?></div><?php endif; ?>

		<?php if ($cars): ?>
			<h2>Cars</h2>
			<ul class="plain"><?php foreach ($cars as $c): ?><li><a href="<?= e(url('/assets/' . $c['id'])) ?>"><?= e($c['nickname']) ?></a></li><?php endforeach; ?></ul>
		<?php endif; ?>
	</div>

	<div>
		<?php if ($canPrivate): ?>
			<div class="section-head">
				<h2>Private</h2>
				<div class="actions">
					<?php if ($reveal): ?><a href="<?= e(url('/people/' . $person['id'])) ?>">Hide numbers</a><?php else: ?><a href="<?= e(url('/people/' . $person['id'], ['reveal' => 1])) ?>">Show numbers</a><?php endif; ?>
				</div>
			</div>
			<p class="hint">Only owners, admins and team managers see this section. Numbers are encrypted, and showing them is recorded in the change log.</p>
			<form method="post" action="<?= e(url('/people/' . $person['id'] . '/private')) ?>" class="stack-form">
				<?= csrf_field() ?>
				<div class="field">
					<label for="allergies">Allergies</label>
					<input id="allergies" name="allergies" maxlength="255" value="<?= e($private['allergies'] ?? '') ?>">
				</div>
				<div class="field">
					<label for="dietary">Dietary restrictions</label>
					<input id="dietary" name="dietary" maxlength="255" value="<?= e($private['dietary'] ?? '') ?>">
				</div>
				<div class="field">
					<label for="emergency_contact">Emergency contact</label>
					<input id="emergency_contact" name="emergency_contact" maxlength="255" value="<?= e($private['emergency_contact'] ?? '') ?>">
				</div>
				<div class="field">
					<label for="known_traveler">TSA Known Traveler #</label>
					<input id="known_traveler" name="known_traveler" maxlength="40" autocomplete="off" placeholder="<?= e(($private['ktn_shown'] ?? '') !== '' ? $private['ktn_shown'] . ' (saved — type to replace)' : '') ?>">
					<div class="help">Leave blank to keep the saved number. Type a single - to remove it.</div>
				</div>
				<div class="form-actions"><button type="submit" class="btn">Save private details</button></div>
			</form>

			<h3>Loyalty numbers</h3>
			<?php if ($loyalty): ?>
				<table class="grid">
					<tbody>
					<?php foreach ($loyalty as $l): ?>
						<tr>
							<td><?= e($l['program']) ?></td>
							<td class="mono"><?= e($l['shown']) ?></td>
							<td class="act"><?= post_button('/people/' . $person['id'] . '/loyalty/' . $l['id'] . '/delete', 'Remove', 'linkish danger', 'Remove this number?') ?></td>
						</tr>
					<?php endforeach; ?>
					</tbody>
				</table>
			<?php else: ?>
				<p class="empty">None saved.</p>
			<?php endif; ?>
			<form method="post" action="<?= e(url('/people/' . $person['id'] . '/loyalty')) ?>" class="inline-fields">
				<?= csrf_field() ?>
				<div class="field">
					<label for="program">Program</label>
					<input id="program" name="program" list="programs" maxlength="60" placeholder="Delta SkyMiles">
					<datalist id="programs">
						<option value="American AAdvantage"><option value="Delta SkyMiles"><option value="United MileagePlus"><option value="Southwest Rapid Rewards">
						<option value="Hilton Honors"><option value="Marriott Bonvoy"><option value="IHG One Rewards"><option value="National Emerald Club"><option value="Hertz Gold Plus">
					</datalist>
				</div>
				<div class="field">
					<label for="number">Number</label>
					<input id="number" name="number" maxlength="60" autocomplete="off">
				</div>
				<div class="field tiny"><button type="submit" class="btn">Add</button></div>
			</form>
		<?php endif; ?>

		<h2>Events</h2>
		<?php if (!$events): ?>
			<p class="empty">Not on any roster yet.</p>
		<?php else: ?>
			<table class="grid">
				<tbody>
				<?php foreach ($events as $ev): ?>
					<tr><td class="nowrap"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?></td><td><a href="<?= e(url('/events/' . $ev['id'] . '/roster')) ?>"><?= e($ev['name']) ?></a><span class="sub"><?= e(implode(' · ', array_filter([$ev['position'], $ev['pit_duty']]))) ?></span></td></tr>
				<?php endforeach; ?>
				</tbody>
			</table>
		<?php endif; ?>
	</div>
</div>
