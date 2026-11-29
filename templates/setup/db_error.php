<h1>Can't reach the database</h1>
<p class="lead">RaceWorks found its config file but couldn't connect to MySQL.</p>
<ul class="plain">
	<li>Check the <code>db</code> name, user and password in <code>config/config.php</code>. cPanel adds your account prefix to both (e.g. <code>jcforbes_raceworks</code>).</li>
	<li>In cPanel → MySQL Databases, make sure the user is added to the database with All privileges.</li>
</ul>
<p class="hint"><?= e($detail) ?></p>
<h2>Server check</h2>
<?= partial('setup/_checks', ['checks' => $checks]) ?>
