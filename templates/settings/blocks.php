<?= partial('settings/_tabs', ['title' => $title, 'active' => 'blocks']) ?>
<p class="lead">Team-wide text for the event doc: attire, safety gear, food notes. Any event can override a section for just that event from its Logistics tab.</p>
<?php
$byKey = [];
foreach ($blocks as $b) {
	$byKey[$b['block_key']][] = $b;
}
?>
<table class="grid">
	<thead><tr><th>Section</th><th>Heading</th><th>Starts with</th><th class="act"></th></tr></thead>
	<tbody>
	<?php foreach ($keys as $key => $label): ?>
		<?php foreach ($byKey[$key] ?? [null] as $b): ?>
			<tr>
				<td><?= e($label) ?></td>
				<?php if ($b): ?>
					<td><?= e($b['title']) ?></td>
					<td class="muted small"><?= e(mb_strimwidth(str_replace(["\r", "\n"], ' ', $b['body']), 0, 90, '…')) ?></td>
					<td class="act"><?php if (can('logistics.edit')): ?><a href="<?= e(url('/blocks/' . $b['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
				<?php else: ?>
					<td colspan="2" class="muted">Not set — left out of the doc</td>
					<td class="act"><?php if (can('logistics.edit')): ?><a href="<?= e(url('/blocks/new', ['key' => $key])) ?>">Write</a><?php endif; ?></td>
				<?php endif; ?>
			</tr>
		<?php endforeach; ?>
	<?php endforeach; ?>
	</tbody>
</table>
