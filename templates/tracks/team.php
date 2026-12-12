<?php
/**
 * A team's own distance, drive time and notes for a shared track (TracksController::team; kept in team_tracks).
 */
use RaceWorks\Core\Form;
?>
<?= page_head($title, [['Tracks', '/tracks'], [$track['name'], '/tracks/' . $track['id']]]) ?>

<p class="hint"><?= e($track['name']) ?> is shared with every team on RaceWorks. These details are your team's alone: no other team sees them.</p>
<?php if ($errors): ?>
	<p class="notice notice-error" role="alert">Check the highlighted fields.</p>
<?php endif; ?>

<form method="post" action="<?= e(url('/tracks/' . $track['id'] . '/team')) ?>" class="resource-form" novalidate>
	<?= csrf_field() ?>
	<?= Form::render($fields, $values, $errors, $ctx) ?>
	<div class="form-actions">
		<button type="submit" class="btn btn-primary">Save</button>
		<a class="btn" href="<?= e(url('/tracks/' . $track['id'])) ?>">Cancel</a>
	</div>
</form>
