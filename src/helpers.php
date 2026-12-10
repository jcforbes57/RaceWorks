<?php
/**
 * helpers.php — small global functions used everywhere, especially templates.
 *
 * Kept as plain functions (not class methods) so templates stay short:
 * <?= e($track['name']) ?> rather than <?= \RaceWorks\Core\Html::escape(...) ?>.
 */

declare(strict_types=1);

use RaceWorks\Core\Auth;
use RaceWorks\Core\Config;
use RaceWorks\Core\Csrf;
use RaceWorks\Core\Db;
use RaceWorks\Core\Flash;
use RaceWorks\Core\HttpException;
use RaceWorks\Core\Response;
use RaceWorks\Core\Scope;
use RaceWorks\Core\Time;
use RaceWorks\Core\Units;
use RaceWorks\Core\View;

// ── Configuration & services ─────────────────────────────────────────────────

function config(string $key, mixed $default = null): mixed {
	return Config::get($key, $default);
}

/** The shared database connection, opened on first use. */
function db(): Db {
	static $db = null;
	return $db ??= Db::fromConfig();
}

/** Team-scoped data access for the signed-in user's current team. See Core/Scope.php. */
function scope(): Scope {
	$teamId = Auth::teamId();
	if ($teamId === null) {
		throw new HttpException(403, 'You are not a member of a team yet.');
	}
	return new Scope(db(), $teamId, Auth::userId());
}

function app_key(): string {
	return (string) config('app_key', '');
}

// ── URLs ─────────────────────────────────────────────────────────────────────

/**
 * The folder the app is served from: '' at a subdomain root, '/raceworks'
 * when it lives at blackforestracing.com/raceworks. Every link goes through
 * url(), so moving between the two only changes this value.
 */
function base_path(): string {
	static $base = null;
	if ($base !== null) {
		return $base;
	}
	$configured = config('base_path');
	if (is_string($configured)) {
		return $base = rtrim($configured, '/');
	}
	// SCRIPT_NAME is public/index.php as the web server sees it:
	//   /index.php                    subdomain whose document root is public/
	//   /raceworks/public/index.php   folder install (root .htaccess forwards into public/)
	$dir = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/index.php')), '/');
	if (str_ends_with($dir, '/public')) {
		$uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
		// The visitor's URL doesn't include /public (the rewrite hid it), so drop it.
		if ($uri !== $dir && !str_starts_with($uri, $dir . '/')) {
			$dir = substr($dir, 0, -strlen('/public'));
		}
	}
	return $base = ($dir === '/' ? '' : $dir);
}

function cookie_path(): string {
	return base_path() . '/';
}

function is_https(): bool {
	$https = $_SERVER['HTTPS'] ?? '';
	return ($https !== '' && $https !== 'off') || strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
}

/** url('/events/abc', ['tab' => 'roster']) → '/raceworks/events/abc?tab=roster' */
function url(string $path = '/', array $query = []): string {
	$query = array_filter($query, fn ($v) => $v !== null && $v !== '');
	$qs = $query ? '?' . http_build_query($query) : '';
	return base_path() . '/' . ltrim($path, '/') . $qs;
}

/** URL for a file in public/, with its modified time appended so browsers re-download after a deploy. */
/**
 * An image or file field's value as an address for the page: our uploads
 * are stored as "/f/{token}" and get the app's base path; links to other
 * sites pass through.
 */
function media_url(?string $value): string {
	if ($value === null || $value === '') {
		return '';
	}
	return str_starts_with($value, '/f/') ? url($value) : $value;
}

function asset(string $path): string {
	$file = RW_ROOT . '/public/' . ltrim($path, '/');
	$version = is_file($file) ? (string) filemtime($file) : RW_VERSION;
	return url($path) . '?v=' . $version;
}

function redirect(string $to): Response {
	return Response::redirect($to);
}

/** Only allow redirecting back to our own pages (never to another site). */
/** This page's path inside the app, with its query: for "come back here" fields. */
function here(): string {
	$uri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
	$base = base_path();
	if ($base !== '' && str_starts_with($uri, $base . '/')) {
		$uri = substr($uri, strlen($base));
	}
	return safe_next($uri, '/');
}

function safe_next(?string $next, string $fallback = '/'): string {
	$next = (string) $next;
	if ($next === '' || $next[0] !== '/' || str_starts_with($next, '//') || str_contains($next, '\\')) {
		return $fallback;
	}
	return $next;
}

// ── Output ───────────────────────────────────────────────────────────────────

/** Escape for HTML. Use it on every value printed into a template. */
function e(mixed $value): string {
	return htmlspecialchars((string) ($value ?? ''), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** The class a part's life state (Garage::lifeState) adds to its bar or figure: ' warn' near the end, ' over' past it. */
function life_class(?string $state): string {
	return ['near' => ' warn', 'over' => ' over'][$state] ?? '';
}

/** Escape text and keep its line breaks. */
function e_lines(?string $text): string {
	return nl2br(e($text), false);
}

/**
 * Very small formatting for longer text fields (doc blocks, notes):
 * blank line → paragraph, "- " → bullet, **bold**. Everything is escaped first.
 */
function rich(?string $text): string {
	$text = trim((string) $text);
	if ($text === '') {
		return '';
	}
	$html = '';
	foreach (preg_split('/\R{2,}/', $text) as $block) {
		$lines = preg_split('/\R/', trim($block));
		$isList = count(array_filter($lines, fn ($l) => preg_match('/^\s*[-*]\s+/', $l))) === count($lines);
		$fmt = fn (string $s) => preg_replace('/\*\*(.+?)\*\*/', '<strong>$1</strong>', e($s));
		if ($isList) {
			$html .= '<ul>' . implode('', array_map(fn ($l) => '<li>' . $fmt(preg_replace('/^\s*[-*]\s+/', '', $l)) . '</li>', $lines)) . '</ul>';
		} else {
			$html .= '<p>' . implode('<br>', array_map($fmt, $lines)) . '</p>';
		}
	}
	return $html;
}

/** Render a page inside the main layout. */
function view(string $template, array $data = []): string {
	return View::render($template, $data);
}

/** The flag table as the JSON block public/js/rw-flags.js reads, for a page that loads it. */
function flags_table_tag(): string {
	return '<script type="application/json" id="rw-flags-table">' . \RaceWorks\Flags::json() . '</script>' . "\n";
}

function partial(string $template, array $data = []): string {
	return View::partial($template, $data);
}

/**
 * A window's explanation, kept hidden in the window until its "?" is pressed (public/js/rw-help.js): everything echoed
 * between help_begin() and help_end($id) is the block's text. $id names the block (lower case, digits, dashes); a window
 * with several shows each under a subheading made from it.
 */
function help_begin(): void {
	ob_start();
}

/** $part: the window this block belongs to when a window's parts move with its root (data-window-part). */
function help_end(string $id, string $part = ''): void {
	// Take the buffer first: echoing the opening tag before ob_get_clean() would put it inside the buffer, and the text would come out ahead of its block.
	$body = (string) ob_get_clean();
	echo '<div class="rw-help-src" hidden data-help="', e($id), '"', $part !== '' ? ' data-window-part="' . e($part) . '"' : '', '><div class="rw-help-body">', $body, '</div></div>';
}

/** A message for the next page; $undo: a form it offers as Undo (Flash::set). */
function flash(string $message, string $type = 'ok', ?array $undo = null): void {
	Flash::set($message, $type, $undo);
}

function csrf_token(): string {
	return Csrf::token();
}

/** Hidden input every POST form needs. */
function csrf_field(): string {
	return '<input type="hidden" name="_csrf" value="' . e(Csrf::token()) . '">';
}

/**
 * A one-button form for actions like Delete (POST, never a GET link).
 * $button: extra attributes for the button, e.g. ['aria-label' => ...] when
 * the label is empty (the job tick); $form: extra attributes for the form
 * (row_action() uses it). A $hidden value that is a list posts as name[].
 */
function post_button(string $action, string $label, string $class = 'btn', ?string $confirm = null, array $hidden = [], array $button = [], array $form = []): string {
	$html = '<form method="post" action="' . e(url($action)) . '" class="inline-form"';
	if ($confirm !== null) {
		$html .= ' data-confirm="' . e($confirm) . '"';
	}
	foreach ($form as $name => $value) {
		$html .= ' ' . e($name) . '="' . e($value) . '"';
	}
	$html .= '>' . csrf_field();
	foreach ($hidden as $name => $value) {
		foreach (is_array($value) ? $value : [$value] as $one) {
			$html .= '<input type="hidden" name="' . e(is_array($value) ? $name . '[]' : $name) . '" value="' . e($one) . '">';
		}
	}
	$attrs = '';
	foreach ($button as $name => $value) {
		$attrs .= ' ' . e($name) . '="' . e($value) . '"';
	}
	return $html . '<button type="submit" class="' . e($class) . '"' . $attrs . '>' . e($label) . '</button></form>';
}

/**
 * The tick box that marks a job done or not done; $back is the page to come
 * back to (the list, Jobs, or a job's edit page).
 */
function job_tick(array $job, string $back, bool $hasSubs = false): string {
	$done = $job['status'] === 'done';
	return row_action('/jobs/' . $job['id'] . '/toggle', '', [
		'class' => 'tick' . ($done ? ' on' : ''),
		'hidden' => ['back' => $back],
		'button' => ['aria-label' => ($done ? 'Mark not done' : 'Mark done') . ($hasSubs ? ' (with its sub-jobs)' : '')],
		'swipe' => 'right',
		'undo' => true,
		'bulk' => $done ? 'undone' : 'done',
	]);
}

// ── Editable lists ───────────────────────────────────────────────────────────
//
// A page only says what its lists and rows can do; public/js/lists.js turns
// that into swipe, long-press select, tap-to-open and reorder, and rw.css
// "Lists" sizes the targets for fingers. Everything stays a plain form or
// link, so a mouse, the keyboard and a browser without JS reach it all.

/**
 * Attributes for a list's container (<ul>, <tbody>).
 * $resource: its rows' resource in src/Resources.php; $bulk: the bulk
 * actions select mode offers (keys of the resource's 'bulk'); $back: the
 * page bulk actions come back to (this one by default); $reorder: the path
 * that saves a new order after a drag (lists.js "Reorder").
 */
function list_attrs(string $resource, array $bulk = [], ?string $back = null, string $reorder = ''): string {
	$html = ' data-list="' . e($resource) . '"';
	if ($bulk) {
		$specs = \RaceWorks\Resources::get($resource)['bulk'];
		$offer = [];
		foreach ($bulk as $action) {
			$offer[$action] = ['label' => $specs[$action]['label'], 'confirm' => !empty($specs[$action]['confirm']), 'kind' => $specs[$action]['kind'] ?? 'normal'];
		}
		$html .= ' data-bulk-action="' . e(url('/' . $resource . '/bulk')) . '" data-bulk="' . json_attr($offer) . '" data-back="' . e($back ?? here()) . '"';
	}
	if ($reorder !== '') {
		$html .= ' data-reorder="' . e($reorder) . '"';
	}
	return $html;
}

/**
 * Attributes for one row: its id, its name (select mode's checkbox reads
 * "Select {title}"), which of its list's bulk actions apply to it
 * ($actions), and the page a tap on the row opens ($open).
 */
function row_attrs(string $id, string $title, array $actions = [], string $open = ''): string {
	return ' data-row="' . e($id) . '" data-title="' . e($title) . '"'
		. ($actions ? ' data-actions="' . e(implode(' ', $actions)) . '"' : '')
		. ($open !== '' ? ' data-open="' . e(url($open)) . '"' : '');
}

/**
 * A row's action button (a post_button) that a swipe on the row also offers.
 * $o: 'class', 'confirm', 'hidden', 'button' (as post_button), and
 *   'swipe' => 'left' | 'right': the side whose swipe offers it;
 *   'undo' => true: safe to run on a full swipe without asking (the flash
 *   offers Undo, or the action is its own opposite, like a tick);
 *   'kind' => 'danger': can't be undone; styled as such where lists.js
 *   shows it ([data-kind] in rw.css);
 *   'bulk' => action: a swipe runs this bulk action of the list on the row
 *   instead of the form (so the flash offers Undo; a tap still posts the form).
 */
function row_action(string $action, string $label, array $o = []): string {
	$form = isset($o['swipe']) ? ['data-swipe' => $o['swipe']] : [];
	if (!empty($o['undo'])) {
		$form['data-undo'] = '1';
	}
	if (isset($o['kind'])) {
		$form['data-kind'] = $o['kind'];
	}
	if (isset($o['bulk'])) {
		$form['data-bulk-run'] = $o['bulk'];
	}
	return post_button($action, $label, $o['class'] ?? 'linkish', $o['confirm'] ?? null, $o['hidden'] ?? [], $o['button'] ?? [], $form);
}

// ── Page header and section tabs ─────────────────────────────────────────────
//
// Every page's header comes from page_head(), so how "up" looks and works is
// decided here once. Up means the page's logical parent (a job list's parent
// is Jobs), never the browser history.

/**
 * The up-link: a chevron to the parent, then the trail from the section root
 * down to that parent. On a phone only "‹ Parent" shows (rw.css "Page header").
 *
 * $trail: [[label, path], ...], top first; the last item is the parent. A
 * path may carry a query ("/parts?type=..."). No trail, no link.
 * $compact: the run sheet's one-line strip, which sets its own type sizes.
 */
function nav_up(array $trail, bool $compact = false): string {
	$trail = array_values($trail);
	if (!$trail) {
		return '';
	}
	$last = count($trail) - 1;
	$link = fn (array $item, string $attrs = '') => '<a href="' . e(url($item[1])) . '"' . $attrs . '>' . e($item[0]) . '</a>';
	// One of the chevron and the parent link is for the keyboard and screen
	// readers, the other a second target for the mouse and fingers. Normally
	// the parent link is the real one; compact, the chevron (the parent's
	// name shows only on very wide screens there).
	$hidden = ' tabindex="-1" aria-hidden="true"';
	$html = '<nav class="nav-up' . ($compact ? ' nav-up-compact' : '') . '" aria-label="Breadcrumb">'
		. '<a class="up" href="' . e(url($trail[$last][1])) . '"'
		. ($compact ? ' rel="up" aria-label="' . e('Up to ' . $trail[$last][0]) . '"' : $hidden) . '>‹</a>';
	foreach ($trail as $i => $item) {
		$html .= $i < $last
			? '<span class="anc">' . $link($item) . '<span class="sep">/</span></span>'
			: $link($item, ' class="parent"' . ($compact ? $hidden : ' rel="up"'));
	}
	return $html . '</nav>';
}

/**
 * A page's header: up-link, title, then meta and actions.
 *
 * $o (all optional):
 *   'meta'        HTML under the title (the caller escapes it)
 *   'meta_id'     id for the meta line, for pages whose script fills it in
 *   'actions'     HTML for the buttons on the right
 *   'after_title' HTML inside the <h1> after the title (status tags)
 *   'title_class' class for the <h1> ("mono" for serial numbers)
 *   'eyebrow'     small text above the title (Settings, the dashboard's date)
 */
function page_head(string $title, array $trail = [], array $o = []): string {
	$html = '<div class="page-head"><div class="page-title">' . nav_up($trail);
	if (($o['eyebrow'] ?? '') !== '') {
		$html .= '<div class="eyebrow">' . e($o['eyebrow']) . '</div>';
	}
	$html .= '<h1' . (($o['title_class'] ?? '') !== '' ? ' class="' . e($o['title_class']) . '"' : '') . '>'
		. e($title) . ($o['after_title'] ?? '') . '</h1>';
	$metaId = (string) ($o['meta_id'] ?? '');
	if (trim((string) ($o['meta'] ?? '')) !== '' || $metaId !== '') {
		$html .= '<div class="meta"' . ($metaId !== '' ? ' id="' . e($metaId) . '"' : '') . '>' . ($o['meta'] ?? '') . '</div>';
	}
	$html .= '</div>';
	if (trim((string) ($o['actions'] ?? '')) !== '') {
		$html .= '<div class="actions">' . $o['actions'] . '</div>';
	}
	return $html . '</div>';
}

/**
 * Tabs across a section (an event's pages, Settings, Garage).
 * $items: [key => [path, label]]; $active: the current key; $label names the
 * nav for screen readers.
 */
function section_tabs(array $items, string $active, string $label): string {
	$html = '<nav class="tabs" aria-label="' . e($label) . '">';
	foreach ($items as $key => [$path, $text]) {
		$html .= '<a href="' . e(url($path)) . '"' . ((string) $key === $active ? ' class="active" aria-current="page"' : '') . '>' . e($text) . '</a>';
	}
	return $html . '</nav>';
}

/** JSON for a data-* attribute or inline script, safely escaped. */
function json_attr(mixed $data): string {
	return e(json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

// ── Permissions ──────────────────────────────────────────────────────────────

function can(string $permission): bool {
	return Auth::can($permission);
}

function require_can(string $permission): void {
	if (!Auth::can($permission)) {
		throw new HttpException(403);
	}
}

// ── Team preferences & formatting ────────────────────────────────────────────

function team(): ?array {
	return Auth::team();
}

function team_pref(string $key, string $default): string {
	return (string) (Auth::team()[$key] ?? $default);
}

/** The team's home time zone. */
function tz(): string {
	return team_pref('timezone', 'America/New_York');
}

function distance_unit(): string {
	return team_pref('distance_unit', 'mi');
}

function tread_unit(): string {
	return team_pref('tread_unit', 'mm');
}

function fuel_unit(): string {
	return team_pref('fuel_unit', 'L');
}

/** Tire pressures: psi, kPa or bar (stored as kPa). */
function pressure_unit(): string {
	return team_pref('pressure_unit', 'psi');
}

/** Tire temperatures: F or C (stored as °C). */
function temp_unit(): string {
	return team_pref('temp_unit', 'F');
}

/**
 * The crew for a car at an event (engineer, data engineer, #1 mechanic), by
 * the entry id or by event + car. Empty roles are left out.
 *
 * @return array<string, string> role => name
 */
function entry_crew(?string $entryId, ?string $eventId = null, ?string $assetId = null): array {
	$where = $entryId ? 'en.id = :id' : 'en.event_id = :event AND en.asset_id = :asset';
	$params = $entryId ? ['id' => $entryId] : ['event' => (string) $eventId, 'asset' => (string) $assetId];
	if (!$entryId && (!$eventId || !$assetId)) {
		return [];
	}
	$row = scope()->one(
		"SELECT e1.first_name AS e_first, e1.last_name AS e_last, e2.first_name AS d_first, e2.last_name AS d_last, e3.first_name AS m_first, e3.last_name AS m_last
		 FROM event_entries en
		 LEFT JOIN people e1 ON e1.id = en.engineer_person_id
		 LEFT JOIN people e2 ON e2.id = en.data_engineer_person_id
		 LEFT JOIN people e3 ON e3.id = en.mechanic_person_id
		 WHERE en.team_id = :team_id AND {$where}",
		$params,
	);
	if (!$row) {
		return [];
	}
	return array_filter([
		'Engineer' => trim(($row['e_first'] ?? '') . ' ' . ($row['e_last'] ?? '')),
		'Data engineer' => trim(($row['d_first'] ?? '') . ' ' . ($row['d_last'] ?? '')),
		'#1 mechanic' => trim(($row['m_first'] ?? '') . ' ' . ($row['m_last'] ?? '')),
	]);
}

/** kPa → the team's pressure unit, as text (blank for no reading). */
function pressure(mixed $kpa): string {
	if ($kpa === null || $kpa === '') {
		return '';
	}
	$unit = pressure_unit();
	return number_format((float) $kpa / (\RaceWorks\Core\Units::KPA_PER[$unit] ?? 1), ['psi' => 2, 'bar' => 3, 'kPa' => 1][$unit] ?? 2);
}

/** °C → the team's temperature unit, as text. */
function temperature(mixed $c): string {
	if ($c === null || $c === '') {
		return '';
	}
	return (string) round(temp_unit() === 'F' ? (float) $c * 9 / 5 + 32 : (float) $c);
}

function weight_unit(): string {
	return team_pref('weight_unit', 'lb');
}

/** kg → number in the team's weight unit (2 decimals, no label). */
function weight(mixed $kg, int $decimals = 2): string {
	if ($kg === null || $kg === '') {
		return '';
	}
	return number_format((float) Units::kgTo((float) $kg, weight_unit()), $decimals);
}

/** The fuel density for an event in kg/L: the event's own, else the team default (6.05 lb/gal). */
function fuel_density(?array $event = null): float {
	$density = $event['fuel_density_kg_l'] ?? null;
	if ($density === null || (float) $density <= 0) {
		$density = Auth::team()['fuel_density_kg_l'] ?? 0.72495;
	}
	return (float) $density;
}

/** km → "123.4 mi" in the team's unit */
function dist(mixed $km, int $decimals = 1): string {
	return Units::distance($km, distance_unit(), $decimals);
}

/** mm → number in the team's tread unit (no unit label) */
function tread(mixed $mm): string {
	return Units::tread($mm, tread_unit());
}

function fmt_date(?string $date, string $format = 'M j, Y'): string {
	if ($date === null || $date === '') {
		return '';
	}
	$ts = strtotime($date);
	return $ts === false ? '' : date($format, $ts);
}

/**
 * A part's status badge from Garage::parts(): on a car (its nickname and position), retired, or spare.
 * long: the part page's wording, "On 979 FL" and the retired date.
 */
function part_status_badge(array $part, bool $long = false): string {
	return match ($part['status']) {
		'installed' => '<span class="st st-installed">' . ($long ? 'On ' : '') . e($part['location']['nickname'] . ' ' . $part['location']['position']) . '</span>',
		'retired' => '<span class="st st-retired">Retired' . ($long && $part['retired_on'] ? ' ' . e(fmt_date($part['retired_on'])) : '') . '</span>',
		default => '<span class="st st-spare">Spare</span>',
	};
}

/** Event date range: "Dec 2–7, 2026", "Nov 30 – Dec 2, 2026". */
function fmt_date_range(?string $start, ?string $end): string {
	if (!$start) {
		return '';
	}
	$s = strtotime($start);
	$e = $end ? strtotime($end) : $s;
	if (date('Y-m-d', $s) === date('Y-m-d', $e)) {
		return date('M j, Y', $s);
	}
	if (date('Y-m', $s) === date('Y-m', $e)) {
		return date('M j', $s) . '–' . date('j, Y', $e);
	}
	if (date('Y', $s) === date('Y', $e)) {
		return date('M j', $s) . ' – ' . date('M j, Y', $e);
	}
	return date('M j, Y', $s) . ' – ' . date('M j, Y', $e);
}

/** UTC → local time in $zone (defaults to the team's zone). */
function fmt_dt(?string $utc, ?string $zone = null, string $format = 'M j, Y g:i A'): string {
	return Time::local($utc, $zone ?? tz(), $format);
}

/** Milliseconds → "1:35.500". Pass $decimals = 0 for clock-style "2:00:00". */
function fmt_ms(?int $ms, bool $withHours = false, int $decimals = 3): string {
	return Time::duration($ms, $withHours, $decimals);
}

function fmt_num(mixed $value, int $decimals = 0): string {
	if ($value === null || $value === '') {
		return '';
	}
	return number_format((float) $value, $decimals);
}

function fmt_money(mixed $value): string {
	if ($value === null || $value === '') {
		return '';
	}
	return '$' . number_format((float) $value, 2);
}

function plural(int|float $count, string $one, ?string $many = null): string {
	$word = ((float) $count === 1.0) ? $one : ($many ?? $one . 's');
	return fmt_num($count, is_float($count) && floor($count) != $count ? 1 : 0) . ' ' . $word;
}

/** "First Last" (or nickname if set) for a people row. */
function person_name(?array $person, bool $preferNickname = false): string {
	if ($person === null) {
		return '';
	}
	if ($preferNickname && !empty($person['nickname'])) {
		return (string) $person['nickname'];
	}
	return trim(($person['first_name'] ?? '') . ' ' . ($person['last_name'] ?? ''));
}

/** Label for an asset row: "965 · 1994 Porsche 964". */
function asset_label(?array $asset, bool $long = false): string {
	if ($asset === null) {
		return '';
	}
	$name = (string) ($asset['nickname'] ?? '');
	if (!$long) {
		return $name;
	}
	$desc = trim(implode(' ', array_filter([$asset['year'] ?? null, $asset['make'] ?? null, $asset['model'] ?? null])));
	return $desc !== '' ? "{$name} · {$desc}" : $name;
}

/** Build select options [id => label] from rows. */
function options(array $rows, string|callable $label, string $key = 'id'): array {
	$out = [];
	foreach ($rows as $row) {
		$out[$row[$key]] = is_callable($label) ? $label($row) : (string) $row[$label];
	}
	return $out;
}

/** Context forms need to convert units and times (see Core/Form.php). */
function form_ctx(?string $zone = null): array {
	return [
		'distance_unit' => distance_unit(),
		'tread_unit' => tread_unit(),
		'fuel_unit' => fuel_unit(),
		'weight_unit' => weight_unit(),
		'pressure_unit' => pressure_unit(),
		'temp_unit' => temp_unit(),
		'tz' => $zone ?? tz(),
	];
}

/**
 * SQL expression for a track session's distance in km: the manual override if
 * someone entered one, otherwise laps × the layout's length. Pass the table
 * aliases used in your query.
 */
function session_km_sql(string $session = 's', string $layout = 'l'): string {
	return "COALESCE({$session}.distance_km_override, {$session}.laps * COALESCE({$layout}.length_km, 0))";
}
