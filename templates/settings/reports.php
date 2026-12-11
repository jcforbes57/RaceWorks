<?= partial('settings/_tabs', ['title' => $title, 'active' => 'reports']) ?>
<p class="lead">A report layout turns a logger export into a data report: which columns are which channels, how they're grouped and how each is drawn. Cars that log the same channels can share one.</p>
<p><a class="btn btn-primary" href="<?= e(url('/settings/reports/new')) ?>">New layout</a></p>
<?php if (!$layouts): ?>
	<p class="empty">No layouts yet. Until a car has one, its reports use a layout guessed from the export's column names: open a session's Data report and choose Layout to start from that guess.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Layout</th><th class="num">Channels</th><th>Cars</th><th class="act"></th></tr></thead>
		<tbody>
			<?php foreach ($layouts as $l): ?>
				<tr>
					<td><a href="<?= e(url('/settings/reports/' . $l['id'])) ?>"><?= e($l['name']) ?></a></td>
					<td class="num"><?= e((string) $l['channels']) ?></td>
					<td><?= isset($cars[$l['id']]) ? e(implode(', ', $cars[$l['id']])) : '<span class="muted">None</span>' ?></td>
					<td class="act"><?= post_button('/settings/reports/' . $l['id'] . '/delete', 'Delete', 'linkish danger', 'Delete the layout "' . $l['name'] . '"? Its cars get a guessed layout until they have another.') ?></td>
				</tr>
			<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
