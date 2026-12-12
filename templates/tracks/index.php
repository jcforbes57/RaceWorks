<?= page_head('Tracks', [], [
	'meta' => e(plural(count($tracks), 'track')),
	'actions' => can('core.edit') ? '<a class="btn btn-primary" href="' . e(url('/tracks/new')) . '">Add track</a>' : '',
]) ?>
<?= partial('tracks/_tabs', ['active' => 'tracks']) ?>

<?php if (!$tracks): ?>
	<p class="empty">No tracks yet.<?php if (can('import.run')): ?> Add them one at a time, or <a href="<?= e(url('/import', ['type' => 'tracks'])) ?>">import your tracks spreadsheet</a>.<?php endif; ?></p>
<?php else: ?>
	<div class="table-scroll">
	<table class="grid">
		<thead><tr><th>Track</th><th>Location</th><th>Layouts</th><th class="num hide-sm">From shop</th><th class="num">Events</th></tr></thead>
		<tbody>
		<?php foreach ($tracks as $t): ?>
			<tr>
				<td>
					<a href="<?= e(url('/tracks/' . $t['id'])) ?>"><?= e($t['name']) ?></a>
					<?php if ((int) $t['is_shared'] === 1): ?> <span class="st st-spare" title="Every team on RaceWorks sees this track">Shared</span><?php endif; ?>
					<?php if ($t['short_name'] && $t['short_name'] !== $t['name']): ?><span class="sub"><?= e($t['short_name']) ?></span><?php endif; ?>
					<?php if ($t['copied_from_name']): ?><span class="sub">Your copy of the shared <?= e($t['copied_from_name']) ?></span><?php endif; ?>
				</td>
				<td><?= e(trim($t['city'] . ($t['state'] ? ', ' . $t['state'] : ''))) ?></td>
				<td>
					<?php foreach ($layouts[$t['id']] ?? [] as $l): ?>
						<div><?= e($l['name']) ?> <span class="muted"><?= e(dist($l['length_km'], 3)) ?></span></div>
					<?php endforeach; ?>
					<?php if (empty($layouts[$t['id']])): ?><span class="tbd">No length</span><?php endif; ?>
				</td>
				<td class="num hide-sm"><?= e($t['distance_from_base_km'] !== null ? dist($t['distance_from_base_km'], 0) : '') ?></td>
				<td class="num"><?= e($t['event_count']) ?></td>
			</tr>
		<?php endforeach; ?>
		</tbody>
	</table>
	</div>
<?php endif; ?>
