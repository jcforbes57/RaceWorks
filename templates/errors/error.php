<div class="page-head">
	<div>
		<div class="eyebrow">Error <?= e($status) ?></div>
		<h1><?= e($title) ?></h1>
	</div>
</div>
<?php if (str_contains($message, "\n")): ?>
	<pre class="error-detail"><?= e($message) ?></pre>
<?php else: ?>
	<p class="lead"><?= e($message) ?></p>
<?php endif; ?>
<p><a href="<?= e(url('/')) ?>">Back to the dashboard</a></p>
