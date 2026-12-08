<?php
use RaceWorks\Core\Auth;
use RaceWorks\Core\Perm;
?>
<?= partial('settings/_tabs', ['title' => $title, 'active' => 'members']) ?>

<?php if ($notice): ?>
	<div class="notice notice-ok">
		<p><?= e($notice['text']) ?></p>
		<p><strong><?= e($notice['email']) ?></strong> · temporary password <code data-select-all><?= e($notice['password']) ?></code></p>
		<p class="small">This is shown once. It isn't stored anywhere you can read it again.</p>
	</div>
<?php endif; ?>

<div class="table-scroll">
<table class="grid">
	<thead><tr><th>Name</th><th>Role</th><th class="hide-sm">Person record</th><th class="hide-sm">Last sign-in</th><th class="act"></th></tr></thead>
	<tbody>
	<?php foreach ($members as $m): ?>
		<tr>
			<td><?= e($m['name']) ?><span class="sub"><?= e($m['email']) ?></span></td>
			<td colspan="2">
				<?php if (!$m['can_change']): ?>
					<?= e(Perm::ROLES[$m['role']] ?? $m['role']) ?>
				<?php else: ?>
				<form method="post" action="<?= e(url('/settings/members/' . $m['id'])) ?>" class="inline-fields member-form">
					<?= csrf_field() ?>
					<select name="role" aria-label="Role">
						<?php foreach (Perm::ROLES as $key => $label): ?>
							<?php if (!isset($roles[$key]) && $m['role'] !== $key) { continue; } ?>
							<option value="<?= e($key) ?>"<?= $m['role'] === $key ? ' selected' : '' ?>><?= e($label) ?></option>
						<?php endforeach; ?>
					</select>
					<select name="person_id" aria-label="Linked person" class="hide-sm">
						<option value="">No person record</option>
						<?php foreach ($people as $pid => $pname): ?>
							<option value="<?= e($pid) ?>"<?= $m['person_id'] === $pid ? ' selected' : '' ?>><?= e($pname) ?></option>
						<?php endforeach; ?>
					</select>
					<button type="submit" class="btn btn-small">Save</button>
				</form>
				<?php endif; ?>
			</td>
			<td class="hide-sm nowrap small muted"><?= e($m['last_login_at'] ? fmt_dt($m['last_login_at'], null, 'M j, g:i A') : 'Never') ?></td>
			<td class="act">
				<?php if ($m['user_id'] === Auth::userId()): ?>
					<span class="muted small">You</span>
				<?php else: ?>
					<?php if ($m['can_reset']): ?><?= post_button('/settings/members/' . $m['id'] . '/reset', 'Reset password', 'linkish', 'Set a new temporary password and sign them out everywhere?') ?><?php endif; ?>
					<?php if ($m['can_change']): ?><?= post_button('/settings/members/' . $m['id'] . '/remove', 'Remove', 'linkish danger', 'Remove ' . $m['name'] . ' from the team?') ?><?php endif; ?>
				<?php endif; ?>
			</td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>

<h2>Add a member</h2>
<form method="post" action="<?= e(url('/settings/members')) ?>" class="resource-form">
	<?= csrf_field() ?>
	<div class="form-grid">
		<div class="field"><label for="m_email">Email</label><input id="m_email" name="email" type="email" required maxlength="190"></div>
		<div class="field"><label for="m_name">Name</label><input id="m_name" name="name" maxlength="120"><div class="help">Needed only if they don't have a RaceWorks account yet</div></div>
		<div class="field"><label for="m_role">Role</label>
			<select id="m_role" name="role">
				<?php foreach ($roles as $key => $label): ?><option value="<?= e($key) ?>"<?= $key === 'viewer' ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
			</select>
		</div>
		<div class="field"><label for="m_person">Person record</label>
			<select id="m_person" name="person_id">
				<option value="">None</option>
				<?php foreach ($people as $pid => $pname): ?><option value="<?= e($pid) ?>"><?= e($pname) ?></option><?php endforeach; ?>
			</select>
		</div>
	</div>
	<div class="form-actions"><button type="submit" class="btn btn-primary">Add member</button></div>
</form>

<h2>What each role can do</h2>
<div class="table-scroll">
<table class="grid">
	<thead><tr><th>Permission</th><?php foreach (Perm::ROLES as $label): ?><th class="num"><?= e($label) ?></th><?php endforeach; ?></tr></thead>
	<tbody>
	<?php foreach (Perm::DESCRIPTIONS as $perm => $desc): ?>
		<tr>
			<td><?= e($desc) ?></td>
			<?php foreach (array_keys(Perm::ROLES) as $role): ?>
				<td class="num"><?= Perm::roleCan($role, $perm) ? '<span class="st st-ok">Yes</span>' : '<span class="muted">—</span>' ?></td>
			<?php endforeach; ?>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
</div>
