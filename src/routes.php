<?php
/**
 * routes.php — every URL RaceWorks answers, in one list.
 *
 * Read a line as: "a GET to /tracks runs TracksController::index()".
 * {id} in a path is passed to the method as an argument.
 *
 * Options (third argument):
 *   'public' => true  no sign-in needed
 *   'perm' => '...'   permission required (default 'view'; see Core/Perm.php;
 *                     'site.admin' for the RaceWorks admin pages)
 */

declare(strict_types=1);

use RaceWorks\Controllers\AdminController;
use RaceWorks\Controllers\AssetsController;
use RaceWorks\Controllers\AuthController;
use RaceWorks\Controllers\BridgeController;
use RaceWorks\Controllers\DashboardController;
use RaceWorks\Controllers\ClockController;
use RaceWorks\Controllers\DocController;
use RaceWorks\Controllers\EventsController;
use RaceWorks\Controllers\FuelController;
use RaceWorks\Controllers\GarageController;
use RaceWorks\Controllers\ImportController;
use RaceWorks\Controllers\JobsController;
use RaceWorks\Controllers\LiveController;
use RaceWorks\Controllers\MeController;
use RaceWorks\Controllers\SetupsController;
use RaceWorks\Controllers\PeopleController;
use RaceWorks\Controllers\RaceMonitorController;
use RaceWorks\Controllers\ReportsController;
use RaceWorks\Controllers\ResourceController;
use RaceWorks\Controllers\SettingsController;
use RaceWorks\Controllers\SetupController;
use RaceWorks\Controllers\Strategy;
use RaceWorks\Controllers\StreamController;
use RaceWorks\Controllers\TelemetryController;
use RaceWorks\Controllers\TracksController;
use RaceWorks\Controllers\TrackMapController;
use RaceWorks\Controllers\TrackApiController;
use RaceWorks\Core\Request;
use RaceWorks\Core\Response;
use RaceWorks\Core\Router;
use RaceWorks\Resources;

return function (Router $r): void {
	// ── Signing in ────────────────────────────────────────────────────────────
	$r->get('/login', [AuthController::class, 'loginForm'], ['public' => true]);
	$r->post('/login', [AuthController::class, 'login'], ['public' => true]);
	$r->post('/logout', [AuthController::class, 'logout']);
	$r->get('/account', [AuthController::class, 'account']);
	$r->post('/account', [AuthController::class, 'accountSave']);
	$r->post('/team/switch', [AuthController::class, 'switchTeam']);

	// Event doc shared by unlisted link — no account needed.
	$r->get('/d/{token}', [DocController::class, 'shared'], ['public' => true]);
	// Uploaded logos, maps, photos and rule books (the random token is the key).
	$r->get('/f/{token}', [\RaceWorks\Controllers\FilesController::class, 'show'], ['public' => true]);
	// Pit clock by unlisted link, for a screen in the pit box without an account.
	$r->get('/c/{token}', [ClockController::class, 'shared'], ['public' => true]);
	$r->get('/c/{token}/data', [ClockController::class, 'sharedData'], ['public' => true]);

	// A car's public live page, overlay and JSON: no sign-in, only while its public link is on.
	$r->get('/live/{key}', [LiveController::class, 'page'], ['public' => true]);
	$r->get('/live/{key}/overlay', [LiveController::class, 'overlay'], ['public' => true]);
	$r->get('/api/live/{key}.json', [LiveController::class, 'json'], ['public' => true]);
	$r->post('/garage/{id}/live', [LiveController::class, 'manage'], ['perm' => 'core.edit']);

	// A car's stream (docs/stream.md): the stream host's bearer-key endpoints, and the people's pages.
	$r->get('/api/stream/{id}', [StreamController::class, 'desired'], ['public' => true]);
	$r->post('/api/stream/{id}/status', [StreamController::class, 'status'], ['public' => true, 'csrf' => false]);
	$r->get('/api/stream/{id}/config', [StreamController::class, 'config'], ['public' => true]);
	$r->get('/garage/{id}/stream', [StreamController::class, 'show']);
	$r->get('/garage/{id}/stream.json', [StreamController::class, 'json']);
	$r->post('/garage/{id}/stream/mode', [StreamController::class, 'mode'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/key', [StreamController::class, 'key'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/youtube', [StreamController::class, 'youtube'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/feeds', [StreamController::class, 'createFeed'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/feeds/{feed}/replace', [StreamController::class, 'replaceFeed'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/feeds/{feed}/revoke', [StreamController::class, 'revokeFeed'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/feeds/{feed}/link', [StreamController::class, 'feedLink'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/stream/overlay', [StreamController::class, 'overlay'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/sentinel/check', [StreamController::class, 'sentinelCheck'], ['perm' => 'strategy.edit']);
	$r->post('/garage/{id}/sentinel/apply', [StreamController::class, 'sentinelApply'], ['perm' => 'strategy.edit']);

	// Database updates after a deploy
	$r->get('/setup/migrate', [SetupController::class, 'migrateForm'], ['perm' => 'team.manage']);
	$r->post('/setup/migrate', [SetupController::class, 'migrate'], ['perm' => 'team.manage']);

	$r->get('/', [DashboardController::class, 'index']);

	// The signed-in person's own settings (any role; they follow the login, not the team).
	$r->get('/me/prefs/sheet-layout', [MeController::class, 'sheetLayout']);
	$r->post('/me/prefs/sheet-layout', [MeController::class, 'sheetLayout']);
	$r->get('/me/prefs/sheet-screen', [MeController::class, 'sheetScreen']);
	$r->post('/me/prefs/sheet-screen', [MeController::class, 'sheetScreen']);
	$r->get('/me/prefs/sheet-folds', [MeController::class, 'sheetFolds']);
	$r->post('/me/prefs/sheet-folds', [MeController::class, 'sheetFolds']);

	// ── Add / edit / delete for everything in src/Resources.php ───────────────
	// Registered before the detail pages below so "/tracks/new" is never
	// mistaken for a track whose id is "new".
	foreach (Resources::names() as $name) {
		$path = Resources::path($name);
		$r->get("/{$path}/new", fn ($req) => (new ResourceController())->create($req, $name));
		$r->post("/{$path}/new", fn ($req) => (new ResourceController())->create($req, $name));
		$r->get("/{$path}/{id}/edit", fn ($req, $id) => (new ResourceController())->edit($req, $name, $id));
		$r->post("/{$path}/{id}/edit", fn ($req, $id) => (new ResourceController())->edit($req, $name, $id));
		$r->post("/{$path}/{id}/delete", fn ($req, $id) => (new ResourceController())->delete($req, $name, $id));
		$r->post("/{$path}/bulk", fn ($req) => (new ResourceController())->bulk($req, $name));
	}

	// ── Core records ──────────────────────────────────────────────────────────
	$r->get('/tracks', [TracksController::class, 'index']);
	$r->get('/tracks/{id}', [TracksController::class, 'show']);
	$r->get('/tracks/{id}/sectors', [TracksController::class, 'sectors']);
	$r->get('/tracks/{id}/sectors.json', [TracksController::class, 'sectorsJson']);
	$r->post('/tracks/{id}/sectors', [TracksController::class, 'saveSectors'], ['perm' => 'core.edit']);
	$r->post('/tracks/{id}/copy', [TracksController::class, 'copy'], ['perm' => 'core.edit']);
	$r->post('/tracks/{id}/switch', [TracksController::class, 'switchTo'], ['perm' => 'core.edit']);
	$r->get('/tracks/{id}/team', [TracksController::class, 'team'], ['perm' => 'core.edit']);
	$r->post('/tracks/{id}/team', [TracksController::class, 'team'], ['perm' => 'core.edit']);
	$r->get('/series', [TracksController::class, 'series']);

	$r->get('/people', [PeopleController::class, 'index']);
	$r->get('/people/{id}', [PeopleController::class, 'show']);
	$r->post('/people/{id}/private', [PeopleController::class, 'savePrivate'], ['perm' => 'people.private']);
	$r->post('/people/{id}/loyalty', [PeopleController::class, 'addLoyalty'], ['perm' => 'people.private']);
	$r->post('/people/{id}/loyalty/{loyaltyId}/delete', [PeopleController::class, 'deleteLoyalty'], ['perm' => 'people.private']);

	// ── Old addresses (until December 2026 the parts pages were /garage and the
	// cars /assets). Bookmarks and pages open on a tablet keep working: a GET
	// moves for good (301), a POST is re-sent to the new address (308, still a
	// POST, so a save from a page loaded before the change isn't lost).
	$moved = fn (string $to) => function (Request $req, string ...$rest) use ($to): Response {
		$q = $req->allQuery();
		$path = $to . ($rest ? '/' . implode('/', array_map('rawurlencode', $rest)) : '');
		return Response::redirect($path . ($q ? '?' . http_build_query($q) : ''), $req->isPost() ? 308 : 301);
	};
	$was = ['public' => true, 'csrf' => false];   // only redirects; the new address checks everything
	foreach (['sets', 'types', 'jugs', 'bulk', 'install', 'wear'] as $page) {
		$r->get('/garage/' . $page, $moved('/parts/' . $page), $was);
		$r->post('/garage/' . $page, $moved('/parts/' . $page), $was);
	}
	foreach (['/assets', '/assets/{a}', '/assets/{a}/{b}', '/assets/{a}/{b}/{c}', '/assets/{a}/{b}/{c}/{d}', '/assets/{a}/{b}/{c}/{d}/{e}'] as $old) {
		$r->get($old, $moved('/garage'), $was);
		$r->post($old, $moved('/garage'), $was);
	}

	// ── Garage: the cars (and trucks and trailers) ───────────────────────────
	$r->get('/garage', [AssetsController::class, 'index']);
	$r->get('/garage/{id}', [AssetsController::class, 'show']);
	$r->post('/garage/{id}/odometer', [AssetsController::class, 'addReading'], ['perm' => 'garage.edit']);
	$r->post('/odometer/{readingId}/delete', [AssetsController::class, 'deleteReading'], ['perm' => 'garage.edit']);
	$r->post('/odometer/{readingId}/unit', [AssetsController::class, 'retypeReading'], ['perm' => 'garage.edit']);

	// ── Events ────────────────────────────────────────────────────────────────
	$r->get('/race-monitor/find', [RaceMonitorController::class, 'find'], ['perm' => 'core.edit']);
	$r->get('/events', [EventsController::class, 'index']);
	$r->get('/events/{id}', [EventsController::class, 'show']);
	$r->get('/events/{id}/roster', [EventsController::class, 'roster']);
	$r->get('/events/{id}/schedule', [EventsController::class, 'schedule']);
	$r->get('/events/{id}/setups', [EventsController::class, 'setups']);
	$r->get('/events/{id}/logistics', [EventsController::class, 'logistics']);
	// The Sessions and Run sheets tabs became the Schedule tab: old links and bookmarks land there.
	foreach (['sessions' => 'mileage', 'strategy' => ''] as $oldTab => $anchor) {
		$r->get('/events/{id}/' . $oldTab, function (Request $req, string $id) use ($anchor): Response {
			$q = $req->allQuery();
			return Response::redirect('/events/' . rawurlencode($id) . '/schedule' . ($q ? '?' . http_build_query($q) : '') . ($anchor ? '#' . $anchor : ''), 301);
		}, $was);
	}
	$r->get('/events/{id}/notes', [EventsController::class, 'notes']);
	$r->post('/events/{id}/notes', [EventsController::class, 'addNote'], ['perm' => 'notes.add']);
	$r->post('/events/{id}/notes/{noteId}', [EventsController::class, 'saveNote'], ['perm' => 'notes.add']);
	$r->post('/events/{id}/notes/{noteId}/review', [EventsController::class, 'reviewNote'], ['perm' => 'notes.add']);
	$r->post('/events/{id}/notes/{noteId}/delete', [EventsController::class, 'deleteNote'], ['perm' => 'notes.add']);
	$r->get('/events/{id}/debrief', [EventsController::class, 'debrief']);
	$r->get('/events/{id}/report', [EventsController::class, 'report']);
	$r->get('/events/{id}/race', [EventsController::class, 'race']);
	$r->post('/events/{id}/debrief/{planId}', [EventsController::class, 'saveClassBest'], ['perm' => 'strategy.edit']);
	$r->get('/events/{eventId}/weekend', [Strategy\WeekendController::class, 'weekend'], ['perm' => 'strategy.edit']);
	$r->post('/events/{eventId}/weekend', [Strategy\WeekendController::class, 'weekend'], ['perm' => 'strategy.edit']);
	$r->post('/events/{id}/roster/quick', [EventsController::class, 'quickRoster'], ['perm' => 'logistics.edit']);
	$r->post('/events/{id}/meals/fill', [EventsController::class, 'fillMeals'], ['perm' => 'logistics.edit']);
	$r->get('/events/{id}/doc', [DocController::class, 'preview']);
	$r->get('/events/{id}/print', [DocController::class, 'print']);
	$r->post('/events/{id}/share', [DocController::class, 'share'], ['perm' => 'logistics.edit']);
	$r->get('/events/{id}/clock', [ClockController::class, 'show']);
	$r->get('/events/{id}/clock/data', [ClockController::class, 'data']);
	$r->post('/events/{id}/clock/share', [ClockController::class, 'share'], ['perm' => 'logistics.edit']);

	// ── Parts ─────────────────────────────────────────────────────────────────
	$r->get('/parts', [GarageController::class, 'index']);
	$r->get('/parts/sets', [GarageController::class, 'sets']);
	$r->get('/parts/types', [GarageController::class, 'types']);
	$r->get('/parts/jugs', [GarageController::class, 'jugs']);
	$r->get('/parts/bulk', [GarageController::class, 'bulkForm'], ['perm' => 'garage.edit']);
	$r->post('/parts/bulk', [GarageController::class, 'bulkSave'], ['perm' => 'garage.edit']);
	$r->get('/parts/install', [GarageController::class, 'installForm'], ['perm' => 'garage.edit']);
	$r->post('/parts/install', [GarageController::class, 'install'], ['perm' => 'garage.edit']);
	$r->post('/installations/{id}/remove', [GarageController::class, 'remove'], ['perm' => 'garage.edit']);
	$r->get('/parts/wear', [GarageController::class, 'wearForm'], ['perm' => 'garage.edit']);
	$r->post('/parts/wear', [GarageController::class, 'wearSave'], ['perm' => 'garage.edit']);
	$r->post('/wear/{id}/delete', [GarageController::class, 'wearDelete'], ['perm' => 'garage.edit']);
	$r->get('/parts/{id}', [GarageController::class, 'part']);
	$r->get('/sets/{id}', [GarageController::class, 'set']);
	$r->post('/sets/{id}/members', [GarageController::class, 'addMember'], ['perm' => 'garage.edit']);
	$r->post('/sets/{id}/members/{memberId}/remove', [GarageController::class, 'removeMember'], ['perm' => 'garage.edit']);
	$r->post('/sets/{id}/mount', [GarageController::class, 'mountSet'], ['perm' => 'garage.edit']);
	$r->post('/sets/{id}/dismount', [GarageController::class, 'dismountSet'], ['perm' => 'garage.edit']);
	$r->post('/parts/{id}/mount', [GarageController::class, 'mountPart'], ['perm' => 'garage.edit']);
	$r->post('/parts/{id}/dismount', [GarageController::class, 'dismountPart'], ['perm' => 'garage.edit']);

	// ── Setups ────────────────────────────────────────────────────────────────
	$r->get('/setups', [SetupsController::class, 'index']);
	$r->get('/setups/new', [SetupsController::class, 'create'], ['perm' => 'setups.edit']);
	$r->post('/setups/new', [SetupsController::class, 'create'], ['perm' => 'setups.edit']);
	$r->get('/setups/templates', [SetupsController::class, 'templates']);
	$r->get('/setups/{id}', [SetupsController::class, 'show']);
	$r->get('/setups/{id}/compare', [SetupsController::class, 'compare']);
	$r->get('/setups/{id}/print', [SetupsController::class, 'print']);

	// ── Jobs ──────────────────────────────────────────────────────────────────
	$r->get('/jobs', [JobsController::class, 'index']);

	// ── Checklists ────────────────────────────────────────────────────────────
	$r->get('/checklists', [\RaceWorks\Controllers\ChecklistsController::class, 'index']);
	$r->post('/checklists', [\RaceWorks\Controllers\ChecklistsController::class, 'start'], ['perm' => 'jobs.edit']);
	$r->get('/checklists/{id}', [\RaceWorks\Controllers\ChecklistsController::class, 'show']);
	$r->get('/checklists/{id}/state', [\RaceWorks\Controllers\ChecklistsController::class, 'state']);
	$r->post('/checklists/{id}/items/{itemId}', [\RaceWorks\Controllers\ChecklistsController::class, 'saveItem'], ['perm' => 'jobs.edit']);
	$r->post('/checklists/{id}/items/{itemId}/job', [\RaceWorks\Controllers\ChecklistsController::class, 'makeJob'], ['perm' => 'jobs.edit']);
	$r->post('/checklists/{id}/archive', [\RaceWorks\Controllers\ChecklistsController::class, 'archive'], ['perm' => 'jobs.edit']);
	$r->get('/job-lists/{id}', [JobsController::class, 'show']);
	$r->post('/job-lists/{id}/add', [JobsController::class, 'quickAdd'], ['perm' => 'jobs.edit']);
	$r->post('/job-lists/{id}/copy', [JobsController::class, 'copy'], ['perm' => 'jobs.edit']);
	$r->post('/job-lists/{id}/archive', [JobsController::class, 'archive'], ['perm' => 'jobs.edit']);
	$r->post('/job-lists/{id}/nest', [JobsController::class, 'nest'], ['perm' => 'jobs.edit']);
	$r->post('/job-lists/{id}/template', [JobsController::class, 'saveTemplate'], ['perm' => 'jobs.edit']);
	$r->post('/job-lists/{id}/order', [JobsController::class, 'order'], ['perm' => 'jobs.edit']);
	$r->post('/jobs/{id}/toggle', [JobsController::class, 'toggle'], ['perm' => 'jobs.edit']);

	// ── Strategy ──────────────────────────────────────────────────────────────
	$r->get('/strategy', [Strategy\SheetController::class, 'index']);
	$r->get('/strategy/{id}', [Strategy\SheetController::class, 'show']);
	$r->get('/strategy/{id}/screen', [Strategy\SheetController::class, 'screen']);
	$r->get('/strategy/{id}/state', [Strategy\SheetController::class, 'state']);
	$r->post('/strategy/{id}/laps', [Strategy\SheetController::class, 'saveLaps'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/planned-note', [Strategy\SheetController::class, 'savePlannedNote'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/summary', [Strategy\SheetController::class, 'summary'], ['perm' => 'strategy.edit']);
	$r->get('/strategy/{id}/weather', [Strategy\InfoController::class, 'weather']);
	$r->get('/strategy/{id}/redmist-token', [Strategy\FillController::class, 'redmistToken']);
	$r->get('/strategy/{id}/pit-stops.json', [Strategy\FillController::class, 'pitStops']);
	$r->get('/strategy/{id}/race-control', [Strategy\InfoController::class, 'raceControl']);
	$r->get('/strategy/{id}/map', [TrackMapController::class, 'page']);
	$r->get('/strategy/{id}/map.json', [TrackMapController::class, 'json']);
	$r->get('/strategy/{id}/fixes.json', [TrackMapController::class, 'fixes']);
	$r->get('/strategy/{id}/speed-profile.json', [TrackMapController::class, 'speedProfile']);
	$r->get('/strategy/{id}/export', [Strategy\InfoController::class, 'export']);
	$r->post('/strategy/{id}/session', [Strategy\FillController::class, 'logSession'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/drivers', [Strategy\SettingsController::class, 'saveDrivers'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/tires', [Strategy\SettingsController::class, 'saveTires'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/fueling', [Strategy\SettingsController::class, 'setFueling'], ['perm' => 'core.edit']);   // the event's fueling mode, for every sheet at it
	$r->post('/strategy/{id}/fuel-plan', [Strategy\SettingsController::class, 'saveFuelPlan'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/retired', [Strategy\SettingsController::class, 'saveRetired'], ['perm' => 'strategy.edit']);
	$r->get('/strategy/{id}/report', [ReportsController::class, 'session']);
	$r->post('/strategy/{id}/report', [ReportsController::class, 'upload'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/report/delete', [ReportsController::class, 'deleteUpload'], ['perm' => 'strategy.edit']);
	$r->get('/strategy/{id}/logger', [Strategy\LoggerController::class, 'logger']);
	$r->post('/strategy/{id}/logger', [Strategy\LoggerController::class, 'logger'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/telemetry', [Strategy\FillController::class, 'telemetry'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/fuel-command', [Strategy\FillController::class, 'fuelCommand'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/timing', [Strategy\FillController::class, 'timing'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/timing-fill', [Strategy\FillController::class, 'timingFill'], ['perm' => 'strategy.edit']);
	$r->post('/strategy/{id}/logger/delete', [Strategy\LoggerController::class, 'deleteLogger'], ['perm' => 'strategy.edit']);

	// Telemetry from the podium-tap bridge: no sign-in or form token, the
	// X-Podium-Tap-Key header identifies the team (Settings → Telemetry keys).
	// Sectors and confirmed corners for the bridge (its key) or a signed-in user; the handler checks which.
	$r->get('/api/tracks.json', [TrackApiController::class, 'list'], ['public' => true]);
	$r->get('/api/tracks/{id}.json', [TrackApiController::class, 'show'], ['public' => true]);
	$r->post('/api/telemetry', [TelemetryController::class, 'ingest'], ['public' => true, 'csrf' => false]);
	$r->get('/api/bridge', [BridgeController::class, 'follow'], ['public' => true]);
	$r->post('/api/bridge/status', [BridgeController::class, 'status'], ['public' => true, 'csrf' => false]);
	$r->post('/api/timing', [BridgeController::class, 'timing'], ['public' => true, 'csrf' => false]);
	$r->post('/strategy/{id}/runs', [Strategy\RunsController::class, 'saveRun']);   // strategy.edit or garage.edit, checked inside

	// Jug weights (crew can enter these without control of the lap log)
	$r->get('/strategy/{id}/fuel', [FuelController::class, 'index']);
	$r->post('/strategy/{id}/fuel/new', [FuelController::class, 'addStop'], ['perm' => 'garage.edit']);
	$r->post('/strategy/{id}/fuel/{stopId}', [FuelController::class, 'save'], ['perm' => 'garage.edit']);
	$r->post('/strategy/{id}/fuel/{stopId}/delete', [FuelController::class, 'deleteStop'], ['perm' => 'garage.edit']);

	// ── Import ────────────────────────────────────────────────────────────────
	$r->get('/import', [ImportController::class, 'index'], ['perm' => 'import.run']);
	$r->post('/import', [ImportController::class, 'preview'], ['perm' => 'import.run']);
	$r->post('/import/run', [ImportController::class, 'run'], ['perm' => 'import.run']);

	// ── RaceWorks admin: every team, above any one of them ────────────────────
	$r->get('/admin', [AdminController::class, 'teams'], ['perm' => 'site.admin']);
	$r->get('/admin/teams/new', [AdminController::class, 'newTeam'], ['perm' => 'site.admin']);
	$r->post('/admin/teams/new', [AdminController::class, 'newTeam'], ['perm' => 'site.admin']);

	// ── Settings ──────────────────────────────────────────────────────────────
	$r->get('/settings', [SettingsController::class, 'team'], ['perm' => 'team.manage']);
	$r->post('/settings', [SettingsController::class, 'saveTeam'], ['perm' => 'team.manage']);
	$r->get('/settings/members', [SettingsController::class, 'members'], ['perm' => 'team.manage']);
	$r->post('/settings/members', [SettingsController::class, 'addMember'], ['perm' => 'team.manage']);
	$r->post('/settings/members/{id}', [SettingsController::class, 'updateMember'], ['perm' => 'team.manage']);
	$r->post('/settings/members/{id}/reset', [SettingsController::class, 'resetPassword'], ['perm' => 'team.manage']);
	$r->post('/settings/members/{id}/remove', [SettingsController::class, 'removeMember'], ['perm' => 'team.manage']);
	$r->get('/settings/blocks', [SettingsController::class, 'blocks'], ['perm' => 'logistics.edit']);
	$r->get('/settings/telemetry', [SettingsController::class, 'telemetryKeys'], ['perm' => 'team.manage']);
	$r->post('/settings/telemetry', [SettingsController::class, 'addTelemetryKey'], ['perm' => 'team.manage']);
	$r->post('/settings/telemetry/bridge', [SettingsController::class, 'pickBridge'], ['perm' => 'team.manage']);
	$r->post('/settings/telemetry/cookie', [SettingsController::class, 'podiumCookie'], ['perm' => 'team.manage']);
	$r->post('/settings/telemetry/{id}/revoke', [SettingsController::class, 'revokeTelemetryKey'], ['perm' => 'team.manage']);
	$r->get('/settings/reports', [ReportsController::class, 'layouts'], ['perm' => 'strategy.edit']);
	$r->get('/settings/reports/new', [ReportsController::class, 'layout'], ['perm' => 'strategy.edit']);
	$r->post('/settings/reports/new', [ReportsController::class, 'saveLayout'], ['perm' => 'strategy.edit']);
	$r->get('/settings/reports/{id}', [ReportsController::class, 'layout'], ['perm' => 'strategy.edit']);
	$r->post('/settings/reports/{id}', [ReportsController::class, 'saveLayout'], ['perm' => 'strategy.edit']);
	$r->post('/settings/reports/{id}/delete', [ReportsController::class, 'deleteLayout'], ['perm' => 'strategy.edit']);
	$r->get('/settings/history', [SettingsController::class, 'history']);
};
