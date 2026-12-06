<?= page_head('People', [], [
	'meta' => e(plural(count($people), 'person', 'people')),
	'actions' => can('core.edit') ? '<a class="btn btn-primary" href="' . e(url('/people/new')) . '">Add person</a>' : '',
]) ?>

<nav class="tabs" aria-label="Filter people">
	<?php foreach ($filters as $key => $label): ?>
		<a href="<?= e(url('/people', ['show' => $key === 'all' ? null : $key])) ?>"<?= $filter === $key ? ' class="active"' : '' ?>><?= e($label) ?></a>
	<?php endforeach; ?>
</nav>

<?php if (!$people): ?>
	<p class="empty">Nobody here yet.<?php if (can('import.run')): ?> Add people one by one, or <a href="<?= e(url('/import', ['type' => 'people'])) ?>">import your crew spreadsheet</a>.<?php endif; ?></p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Name</th><th>Role</th><th>Phone</th><th class="hide-sm">Email</th><th class="hide-sm">Is</th><th class="num">Events</th></tr></thead>
		<tbody<?= list_attrs('people', can('core.edit') ? ['inactive', 'active'] : []) ?>>
		<?php foreach ($people as $p): ?>
			<tr<?= row_attrs($p['id'], person_name($p), [$p['is_active'] ? 'inactive' : 'active'], '/people/' . $p['id']) ?>>
				<td><a href="<?= e(url('/people/' . $p['id'])) ?>"><?= e(person_name($p)) ?></a><?php if ($p['nickname']): ?><span class="sub">“<?= e($p['nickname']) ?>”</span><?php endif; ?></td>
				<td><?= e($p['primary_role']) ?><?php if ($p['secondary_role']): ?><span class="sub"><?= e($p['secondary_role']) ?></span><?php endif; ?></td>
				<td class="nowrap"><?php if ($p['phone']): ?><a href="tel:<?= e(preg_replace('/[^0-9+]/', '', $p['phone'])) ?>"><?= e($p['phone']) ?></a><?php endif; ?></td>
				<td class="hide-sm"><?php if ($p['email']): ?><a href="mailto:<?= e($p['email']) ?>"><?= e($p['email']) ?></a><?php endif; ?></td>
				<td class="hide-sm small muted"><?= e(implode(', ', array_filter([$p['is_crew'] ? 'crew' : null, $p['is_driver'] ? 'driver' : null, $p['is_client'] ? 'client' : null]))) ?></td>
				<td class="num"><?= e($p['events']) ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>
