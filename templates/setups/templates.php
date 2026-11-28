<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/setups')) ?>">Setups</a></div>
		<h1>Setup sheet templates</h1>
		<div class="meta">The fields on each car's sheet</div>
	</div>
	<div class="actions">
		<?php if (can('setups.edit')): ?><a class="btn btn-primary" href="<?= e(url('/setup-templates/new')) ?>">New template</a><?php endif; ?>
	</div>
</div>
<p class="lead">A template is plain text: <code>## Section</code> lines, then one field per line as <code>Label | unit | corners</code> (or <code>axle</code>, or nothing for a single value). The first setup you record creates a standard one if none exists.</p>
<?php if (!$templates): ?>
	<p class="empty">No templates yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Template</th><th class="num">Fields</th><th class="num">Setups</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($templates as $t): ?>
			<?php $fields = array_sum(array_map(fn ($s) => count($s['fields']), \RaceWorks\SetupSheet::parse($t['definition']))); ?>
			<tr>
				<td><?= e($t['name']) ?></td>
				<td class="num"><?= e($fields) ?></td>
				<td class="num"><?= e($t['used']) ?></td>
				<td class="act"><?php if (can('setups.edit')): ?><a href="<?= e(url('/setup-templates/' . $t['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
