<?php
/**
 * The sector and corner editor (public/js/track-sectors-editor.js).
 * $track, $editable; editing needs core.edit and a track the team may change (a shared one only a RaceWorks admin
 * changes), anyone signed in may look.
 */
$canEdit = can('core.edit') && $editable;
?>
<link rel="stylesheet" href="<?= e(asset('css/track-map.css')) ?>">
<link rel="stylesheet" href="<?= e(asset('css/track-sectors.css')) ?>">
<?= page_head('Sectors and corners', [['Tracks', '/tracks'], [$track['name'], '/tracks/' . $track['id']]], [
	'meta' => 'Loading…',
	'meta_id' => 'se-summary',
	'actions' => $canEdit ? '<span class="se-status muted small" id="se-status" aria-live="polite"></span><button type="button" class="btn btn-primary" id="se-save" disabled>Save</button>' : '',
]) ?>

<?php if (!$editable && (int) $track['is_shared'] === 1): ?>
	<p class="hint">A shared track: every team on RaceWorks uses these sector lines and corners. To change them for your team, make your own copy from the <a href="<?= e(url('/tracks/' . $track['id'])) ?>">track page</a>.</p>
<?php endif; ?>
<div class="sector-editor" id="sector-editor" data-url="<?= e('/tracks/' . $track['id'] . '/sectors.json') ?>"<?php if ($canEdit): ?> data-save="<?= e('/tracks/' . $track['id'] . '/sectors') ?>"<?php endif; ?>>
	<div class="se-main">
		<?php if ($canEdit): ?>
		<div class="se-tools" role="group" aria-label="Tool">
			<button type="button" class="btn btn-small" data-tool="select" aria-pressed="true">Select and drag</button>
			<button type="button" class="btn btn-small" data-tool="sector" aria-pressed="false">Add sector line</button>
			<button type="button" class="btn btn-small" data-tool="corner" aria-pressed="false">Add corner</button>
			<span class="se-hint muted small" id="se-hint"></span>
		</div>
		<?php endif; ?>
		<div class="tm-stage se-stage">
			<svg class="tm-svg se-svg" role="img" aria-label="<?= e($track['name']) ?> outline with sector lines and corners" hidden></svg>
			<p class="tm-empty empty" id="se-empty">Loading the track…</p>
		</div>
	</div>
	<aside class="se-side">
		<h2>Sectors</h2>
		<p class="empty" id="se-sectors-empty" hidden>No sector lines yet: the whole lap is one sector.</p>
		<table class="grid se-table" id="se-sectors"><tbody></tbody></table>
		<h2>Sector lines</h2>
		<div id="se-bounds" class="se-list"></div>
		<div id="se-suggested-box" hidden>
			<h2>Suggested corners</h2>
			<p class="hint">Found from the track's outline where it bends. They are only suggestions: accepting one places and numbers it but does not confirm it; tick <b>ok</b> on each corner you have checked to put it on air. Rename, renumber or add what is missing. Saving keeps just the corners you accepted or placed.</p>
			<div id="se-suggested" class="se-list"></div>
		</div>
		<h2>Corners</h2>
		<div id="se-corners" class="se-list"></div>
		<p class="hint">The start/finish line is the first boundary, so each line you add makes one more sector; they order themselves by position along the lap. Only <b>confirmed</b> corners are used on air and in the data feed.</p>
	</aside>
</div>
<script src="<?= e(asset('js/track-map-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-map-draw.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-sectors-core.js')) ?>" defer></script>
<script src="<?= e(asset('js/track-sectors-editor.js')) ?>" defer></script>
