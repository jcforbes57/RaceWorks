<?php
/**
 * public/index.php — the front controller.
 *
 * public/.htaccess sends every request that isn't a real file (CSS, JS,
 * images) here. One entry point means sign-in checks, form tokens and error
 * handling happen in one place (src/Core/App.php) instead of at the top of
 * every page, which is how ShopWorks pages each include security.php.
 */

declare(strict_types=1);

require dirname(__DIR__) . '/src/bootstrap.php';

RaceWorks\Core\App::run();
