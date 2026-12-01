<div class="page-head">
	<div>
		<div class="crumbs"><a href="<?= e(url('/events')) ?>">Events</a></div>
		<h1>Series</h1>
	</div>
	<div class="actions">
		<?php if (can('core.edit')): ?><a class="btn btn-primary" href="<?= e(url('/series/new')) ?>">Add series</a><?php endif; ?>
	</div>
</div>
<?php if (!$series): ?>
	<p class="empty">No series yet.</p>
<?php else: ?>
	<table class="grid">
		<thead><tr><th>Series</th><th>Links</th><th class="num">Events</th><th class="act"></th></tr></thead>
		<tbody>
		<?php foreach ($series as $s): ?>
			<tr>
				<td><?= e($s['name']) ?><?= $s['short_name'] ? ' <span class="muted">(' . e($s['short_name']) . ')</span>' : '' ?></td>
				<td>
					<?php if ($s['website_url']): ?><a href="<?= e($s['website_url']) ?>" target="_blank" rel="noopener">Website</a><?php endif; ?>
					<?php if ($s['rulebook_url']): ?> · <a href="<?= e(media_url($s['rulebook_url'])) ?>" target="_blank" rel="noopener">Rule book</a><?php endif; ?>
				</td>
				<td class="num"><?= e($s['event_count']) ?></td>
				<td class="act"><?php if (can('core.edit')): ?><a href="<?= e(url('/series/' . $s['id'] . '/edit')) ?>">Edit</a><?php endif; ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
<?php endif; ?>
