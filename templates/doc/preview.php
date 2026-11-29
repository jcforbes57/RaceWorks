<div class="doc-toolbar">
	<a class="btn btn-primary" href="<?= e(url('/events/' . $event['id'] . '/print')) ?>" target="_blank" rel="noopener">Print / Save as PDF</a>
	<?php if (can('logistics.edit')): ?>
		<a class="btn" href="<?= e(url('/events/' . $event['id'] . '/logistics')) ?>">Edit content</a>
		<?php if ($shareUrl): ?>
			<?= post_button('/events/' . $event['id'] . '/share', 'Turn off share link', 'btn', 'Turn off the share link? Anyone using it will lose access.', ['enable' => '0']) ?>
		<?php else: ?>
			<?= post_button('/events/' . $event['id'] . '/share', 'Create share link', 'btn', null, ['enable' => '1']) ?>
		<?php endif; ?>
	<?php endif; ?>
</div>
<?php if ($shareUrl): ?>
	<p class="hint">Share link — anyone with it can read this doc without signing in:<br><code data-select-all><?= e($shareUrl) ?></code></p>
<?php endif; ?>
<?= $doc ?>
