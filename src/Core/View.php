<?php
declare(strict_types=1);

namespace RaceWorks\Core;

/**
 * Renders templates/*.php files.
 *
 * Templates are plain PHP and HTML. Values passed in $data become variables
 * inside the template, so view('tracks/show', ['track' => $t]) gives the
 * template a $track variable. Always print values with e() — it escapes HTML
 * so a track named <script> shows as text instead of running.
 */
final class View {
	/** Render a page inside templates/layout.php (pass $layout = null for none). */
	public static function render(string $template, array $data = [], ?string $layout = 'layout'): string {
		$content = self::partial($template, $data);
		if ($layout === null) {
			return $content;
		}
		return self::partial($layout, array_merge($data, ['content' => $content]));
	}

	/**
	 * Render one template file and return its HTML.
	 *
	 * The parameters are named $__name and $__data on purpose: extract() turns
	 * each data key into a variable but skips names that already exist, so a
	 * parameter called $template would silently hide a page's own $template
	 * value (the setup form found this one).
	 */
	public static function partial(string $__name, array $__data = []): string {
		$__file = RW_ROOT . '/templates/' . $__name . '.php';
		if (!preg_match('#^[a-z0-9_/-]+$#', $__name) || !is_file($__file)) {
			throw new \RuntimeException("Template not found: {$__name}");
		}
		extract($__data, EXTR_SKIP);
		ob_start();
		try {
			include $__file;
		} catch (\Throwable $e) {
			ob_end_clean();
			throw $e;
		}
		return (string) ob_get_clean();
	}
}
