<div class="page-head">
	<div>
		<h1>Run Sheets</h1>
		<div class="meta">Live lap logs with fuel for practice/testing, qualifying and races (with stint and pit strategy)</div>
	</div>
</div>

<?php if (!$events): ?>
	<p class="empty">Run sheets belong to an event. <?php if (can('core.edit')): ?><a href="<?= e(url('/events/new')) ?>">Add an event</a> first.<?php endif; ?></p>
<?php endif; ?>

<?php $shownPast = false; foreach ($events as $ev): ?>
	<?php
	$past = $ev['end_date'] < $today;
	$list = $plans[$ev['id']] ?? [];
	if ($past && !$list) {
		continue;
	}
	if ($past && !$shownPast) {
		$shownPast = true;
		echo '<h2>Past events</h2>';
	}
	?>
	<div class="section-head">
		<h2><a href="<?= e(url('/events/' . $ev['id'])) ?>"><?= e($ev['name']) ?></a> <span class="muted small"><?= e(fmt_date_range($ev['start_date'], $ev['end_date'])) ?><?= $ev['track_name'] ? ' · ' . e($ev['track_name']) : '' ?><?= $ev['fueling'] === 'jugs' ? ' · fuel jugs' : '' ?></span></h2>
		<div class="actions"><?php if (can('strategy.edit')): ?><a href="<?= e(url('/plans/new', ['event_id' => $ev['id']])) ?>">+ New run sheet</a><?php endif; ?></div>
	</div>
	<?php if (!$list): ?>
		<p class="empty">No run sheets yet.</p>
	<?php else: ?>
		<table class="grid">
			<tbody>
			<?php foreach ($list as $p): ?>
				<tr>
					<td><a href="<?= e(url('/strategy/' . $p['id'])) ?>"><strong><?= e($p['name']) ?></strong></a><?php $m = $p['mode'] ?? 'race'; ?> <span class="mode-tag mode-<?= e($m) ?>"><?= e(['practice' => 'Practice', 'qualifying' => 'Qualifying', 'race' => 'Race'][$m]) ?></span><?= $p['nickname'] ? '<span class="sub">' . e(($p['race_number'] ? '#' . $p['race_number'] . ' · ' : '') . $p['nickname']) . '</span>' : '' ?></td>
					<td class="num"><?= e(fmt_ms((int) $p['race_length_ms'], true, 0)) ?></td>
					<td class="num"><?= e(plural((int) $p['lap_rows'], 'row')) ?></td>
					<td class="act"><a href="<?= e(url('/strategy/' . $p['id'])) ?>">Open sheet</a></td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
	<?php endif; ?>
<?php endforeach; ?>
