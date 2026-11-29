<table class="grid checks">
	<tbody>
	<?php foreach ($checks as [$label, $ok, $hint]): ?>
		<tr>
			<td class="check-state <?= $ok ? 'ok' : 'bad' ?>"><?= $ok ? 'OK' : 'Fix' ?></td>
			<td><?= e($label) ?><?php if (!$ok): ?><div class="hint"><?= e($hint) ?></div><?php endif; ?></td>
		</tr>
	<?php endforeach; ?>
	</tbody>
</table>
