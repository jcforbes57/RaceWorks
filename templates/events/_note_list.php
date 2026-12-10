<?php
/**
 * A list of event notes (Notes tab and the debrief). $next: where actions
 * return to. $editId / $noteForm: the note being edited in place, if any.
 */
$base = '/events/' . $event['id'];
$editId ??= '';
$noteForm ??= null;
$me = \RaceWorks\Core\Auth::userId();
?>
<ul class="note-list">
<?php foreach ($notes as $n):
	$reviewed = $n['reviewed_at'] !== null;
	$fromLap = !empty($n['lap_id']);   // typed on a lap of a run sheet (RunSheetNotes)
	$mine = $n['created_by'] === $me || can('core.edit');
	$zone = $event['zone'] ?? tz();
	?>
	<li class="note note-<?= e($n['kind']) ?><?= $reviewed ? ' reviewed' : '' ?>" id="note-<?= e($n['id']) ?>">
		<?php if ($noteForm && $editId === $n['id'] && $mine && can('notes.add')): ?>
			<?php $noteForm($n); ?>
		<?php else: ?>
			<div class="note-head">
				<span class="note-kind"><?= e(\RaceWorks\Debrief::KINDS[$n['kind']] ?? 'Note') ?></span>
				<?php if ($n['car_name']): ?><span class="note-tag"><?= e($n['car_name']) ?></span><?php endif; ?>
				<?php if ($n['plan_name']): ?><a class="note-tag" href="<?= e(url('/strategy/' . $n['plan_id'])) ?>"><?= e($n['plan_name']) ?></a><?php endif; ?>
				<?php if ($fromLap): ?><span class="note-tag note-lap" title="Typed on the run sheet"><?= e($n['lap_label']) ?></span><?php endif; ?>
				<span class="note-who muted small"><?= $fromLap ? 'Run sheet' . ($n['author'] ? ' · ' . e($n['author']) : '') : e($n['author'] ?? 'Someone') ?> · <?= e(fmt_dt($n['created_at'], $zone, 'D g:i A')) ?></span>
			</div>
			<div class="note-body"><?= e_lines($n['body']) ?></div>
			<div class="note-actions small">
				<?php if ($reviewed): ?><span class="muted">Reviewed<?= $n['reviewer'] ? ' by ' . e($n['reviewer']) : '' ?> <?= e(fmt_dt($n['reviewed_at'], $zone, 'D M j')) ?></span><?php endif; ?>
				<?php if (can('notes.add')): ?>
					<?= post_button($base . '/notes/' . $n['id'] . '/review', $reviewed ? 'Reopen' : 'Mark reviewed', 'btn btn-small', null, ['next' => $next]) ?>
					<?php if ($fromLap): ?>
						<?php // The text is the lap's: here it gets a kind; it's changed or cleared on the run sheet. ?>
						<form method="post" action="<?= e(url($base . '/notes/' . $n['id'])) ?>" class="inline-form note-kind-form">
							<?= csrf_field() ?><input type="hidden" name="next" value="<?= e($next) ?>">
							<select name="kind" aria-label="Kind" data-autosubmit>
								<?php foreach (\RaceWorks\Debrief::KINDS as $k => $label): ?><option value="<?= e($k) ?>"<?= $n['kind'] === $k ? ' selected' : '' ?>><?= e($label) ?></option><?php endforeach; ?>
							</select>
						</form>
						<a href="<?= e(url('/strategy/' . $n['plan_id'])) ?>">Edit on the run sheet</a>
					<?php elseif ($mine): ?>
						<a href="<?= e(url($base . '/notes', ['edit' => $n['id']])) ?>#note-<?= e($n['id']) ?>">Edit</a>
					<?php endif; ?>
					<?php if ($mine && !$fromLap): ?>
						<?= post_button($base . '/notes/' . $n['id'] . '/delete', 'Delete', 'btn btn-small btn-danger', 'Delete this note?', ['next' => $next]) ?>
					<?php endif; ?>
				<?php endif; ?>
			</div>
		<?php endif; ?>
	</li>
<?php endforeach; ?>
</ul>
