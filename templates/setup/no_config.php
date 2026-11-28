<h1>Set up RaceWorks</h1>
<?php if ($configExists): ?>
	<p class="lead">config/config.php exists, but its <code>app_key</code> is missing or too short.</p>
<?php else: ?>
	<p class="lead">RaceWorks needs a configuration file before it can start.</p>
<?php endif; ?>

<ol class="steps">
	<li>In cPanel → <strong>MySQL Databases</strong>, create a database and a user, then add the user to the database with <em>All privileges</em>.</li>
	<li>In cPanel → <strong>File Manager</strong>, open the RaceWorks folder, copy <code>config/config.example.php</code> to <code>config/config.php</code>, and fill in the database name, user and password.</li>
	<li>Paste this freshly generated key as the <code>app_key</code> value:
		<pre class="key" data-select-all><?= e($key) ?></pre>
		<p class="hint">Keep a copy somewhere safe (a password manager). It encrypts private data; if it's lost, those fields can't be read again.</p>
	</li>
	<li>Reload this page.</li>
</ol>

<h2>Server check</h2>
<?= partial('setup/_checks', ['checks' => $checks]) ?>
<p class="hint">Detected location: <code><?= e($base === '' ? '/ (site root)' : $base) ?></code></p>
