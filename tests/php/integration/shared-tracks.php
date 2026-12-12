<?php
/**
 * Shared tracks (migration 067, src/Tracks.php): a master list every team sees, changed only by a RaceWorks admin;
 * a team's own copy, and giving one up for the shared track. Required from tests/run.php: uses its $a, $b, $teamA
 * and $teamB.
 */

declare(strict_types=1);

use RaceWorks\Core\Auth;
use RaceWorks\Core\Request;
use RaceWorks\Core\Uuid;
use RaceWorks\Tracks;
use RaceWorks\TrackSectors;

// ── A team's track becomes shared ──
$shTrack = $a->insert('tracks', ['name' => 'Road Atlanta', 'short_name' => 'RA', 'timezone' => 'America/New_York', 'distance_from_base_km' => 100, 'drive_minutes_from_base' => 75, 'notes' => 'Team A secret: pit 14']);
$shFull = $a->insert('track_layouts', ['track_id' => $shTrack, 'name' => 'Full course', 'length_km' => 4.088, 'is_default' => 1]);
$shShort = $a->insert('track_layouts', ['track_id' => $shTrack, 'name' => 'Short', 'length_km' => 2.1]);
$a->execute("INSERT INTO track_outlines (track_id, team_id, outline_json, built_at) VALUES (:t, :team_id, '[[34.1,-83.8],[34.2,-83.9]]', UTC_TIMESTAMP())", ['t' => $shTrack]);
$a->insert('track_sector_marks', ['track_id' => $shTrack, 'name' => 'S1/S2', 'lat' => 34.15, 'lon' => -83.81], false);
$a->insert('track_corners', ['track_id' => $shTrack, 'number' => 1, 'name' => 'Turn 1', 'lat' => 34.16, 'lon' => -83.82, 'confirmed' => 1], false);

check(Tracks::find($b, $shTrack) === null, 'shared tracks: another team can\'t see a team\'s own track');
check(Tracks::setShared($a, Tracks::find($a, $shTrack), true) === null, 'shared tracks: a team\'s own track is shared');
$shRaw = db()->one('SELECT * FROM tracks WHERE id = :id', ['id' => $shTrack]);
check((int) $shRaw['is_shared'] === 1 && $shRaw['notes'] === null && $shRaw['distance_from_base_km'] === null, 'shared tracks: sharing takes the team\'s notes and distance off the track row');
$shA = Tracks::find($a, $shTrack);
check($shA['notes'] === 'Team A secret: pit 14' && (float) $shA['distance_from_base_km'] === 100.0 && (int) $shA['drive_minutes_from_base'] === 75 && $shA['own'], 'shared tracks: the sharing team keeps its notes, distance and drive time (team_tracks)');
$shB = Tracks::find($b, $shTrack);
check($shB !== null && !$shB['own'] && $shB['notes'] === null && $shB['distance_from_base_km'] === null, 'shared tracks: another team sees the track, but none of the first team\'s notes or distance');
check(!Tracks::editable($shB) && !Tracks::editable($shA), 'shared tracks: no one but a RaceWorks admin may change a shared track, its own team included');
check(throws(fn () => Tracks::requireEditable($shB)), 'shared tracks: changing one is refused');
check(count(Tracks::layouts($b, $shTrack)) === 2 && Tracks::layout($b, $shFull)['name'] === 'Full course', 'shared tracks: another team sees its layouts');
check(TrackSectors::find($b, $shTrack) !== null && TrackSectors::find($b, 'ra')['id'] === $shTrack, 'shared tracks: another team finds it by id and by slug');
$shDocB = TrackSectors::document($b, TrackSectors::find($b, $shTrack), (int) (microtime(true) * 1000), false);
check(count($shDocB['boundaries']) === 1 && count($shDocB['corners']) === 1 && $shDocB['outline'] !== null, 'shared tracks: another team sees its outline, sector lines and corners');

// Team B races there, with its own notes.
$shCarB = $b->insert('assets', ['kind' => 'car', 'nickname' => 'B car', 'base_km' => 0]);
$shEventB = $b->insert('events', ['name' => 'Petit', 'start_date' => '2026-10-01', 'end_date' => '2026-10-03', 'track_id' => $shTrack, 'layout_id' => $shFull]);
$shSessionB = $b->insert('track_sessions', ['asset_id' => $shCarB, 'layout_id' => $shFull, 'starts_at' => '2026-10-02 14:00:00', 'laps' => 10]);
Tracks::saveTeamFields($b, $shTrack, ['distance_from_base_km' => 900, 'notes' => 'Team B notes']);
check(Tracks::find($b, $shTrack)['notes'] === 'Team B notes' && Tracks::find($a, $shTrack)['notes'] === 'Team A secret: pit 14', 'shared tracks: each team\'s notes are its own');
check(Tracks::otherTeams($a, $shTrack) === 1, 'shared tracks: counts the other teams racing at a track');
check(str_contains((string) Tracks::setShared($a, Tracks::find($a, $shTrack), false), '1 other team has'), 'shared tracks: can\'t stop sharing while another team races there');
check((int) db()->value('SELECT is_shared FROM tracks WHERE id = :id', ['id' => $shTrack]) === 1, 'shared tracks: the refused unshare changed nothing');

// ── Team B makes its own copy ──
$shCopy = Tracks::copy($b, Tracks::find($b, $shTrack));
$shCopyRow = Tracks::find($b, $shCopy);
check($shCopyRow['own'] && (int) $shCopyRow['is_shared'] === 0 && $shCopyRow['copied_from'] === $shTrack && $shCopyRow['name'] === 'Road Atlanta', 'copy: the team gets its own track, marked as a copy of the shared one');
check($shCopyRow['notes'] === 'Team B notes' && (float) $shCopyRow['distance_from_base_km'] === 900.0, 'copy: the team\'s own notes and distance go with it, not the first team\'s');
check((int) $b->value('SELECT COUNT(*) FROM team_tracks WHERE team_id = :team_id AND track_id = :t', ['t' => $shTrack]) === 0, 'copy: the team\'s details for the shared track are moved, not left behind');
$shCopyLayouts = array_column(Tracks::layouts($b, $shCopy), null, 'name');
check(count($shCopyLayouts) === 2 && (float) $shCopyLayouts['Short']['length_km'] === 2.1 && $shCopyLayouts['Full course']['team_id'] === $teamB, 'copy: its layouts are copied, as the team\'s own');
check((int) $b->value('SELECT COUNT(*) FROM track_outlines WHERE team_id = :team_id AND track_id = :t', ['t' => $shCopy]) === 1
	&& (int) $b->value('SELECT COUNT(*) FROM track_sector_marks WHERE team_id = :team_id AND track_id = :t', ['t' => $shCopy]) === 1
	&& (int) $b->value('SELECT COUNT(*) FROM track_corners WHERE team_id = :team_id AND track_id = :t', ['t' => $shCopy]) === 1, 'copy: the outline, sector lines and corners are copied');
$shEv = $b->find('events', $shEventB);
check($shEv['track_id'] === $shCopy && $shEv['layout_id'] === $shCopyLayouts['Full course']['id'], 'copy: the team\'s events move to the copy, each on the copied layout');
check($b->find('track_sessions', $shSessionB)['layout_id'] === $shCopyLayouts['Full course']['id'], 'copy: the team\'s sessions move to the copied layout');
check(Tracks::otherTeams($a, $shTrack) === 0 && count(Tracks::layouts($a, $shTrack)) === 2, 'copy: the shared track is untouched, and no other team uses it now');
check(Tracks::editable($shCopyRow), 'copy: the team may change its copy');

// ── ...and gives it up again ──
$shMatches = Tracks::sharedMatches($b, $shCopyRow);
check($shMatches !== [] && $shMatches[0]['id'] === $shTrack && $shMatches[0]['match'], 'switch: the shared track a copy came from is the best match');
check(Tracks::switchTo($b, $shCopyRow, Tracks::find($b, $shTrack)) === [], 'switch: layouts of the same name move with nothing to say');
check(Tracks::find($b, $shCopy) === null, 'switch: the team\'s own track is deleted');
$shEv = $b->find('events', $shEventB);
check($shEv['track_id'] === $shTrack && $shEv['layout_id'] === $shFull && $b->find('track_sessions', $shSessionB)['layout_id'] === $shFull, 'switch: events and sessions move back to the shared layouts');
check(Tracks::find($b, $shTrack)['notes'] === 'Team B notes', 'switch: the team\'s notes move to its details for the shared track');

// A team's own track of a different name: matched by short name, layouts by name or the nearest length.
$shOwn = $b->insert('tracks', ['name' => 'Michelin Raceway', 'short_name' => 'R.A.', 'timezone' => 'America/New_York']);
$shOwnClub = $b->insert('track_layouts', ['track_id' => $shOwn, 'name' => 'Club', 'length_km' => 2.0]);
$shSession2 = $b->insert('track_sessions', ['asset_id' => $shCarB, 'layout_id' => $shOwnClub, 'starts_at' => '2026-10-05 14:00:00', 'laps' => 4]);
$shOwnRow = Tracks::find($b, $shOwn);
check((Tracks::sharedMatches($b, $shOwnRow)[0]['id'] ?? null) === $shTrack, 'switch: a track with the same short name is a match');
check(Tracks::switchTo($b, $shOwnRow, Tracks::find($b, $shTrack)) === ['Club became Short (the nearest length)'], 'switch: a layout with no namesake goes to the nearest length, and says so');
check($b->find('track_sessions', $shSession2)['layout_id'] === $shShort, 'switch: the session is on the nearest layout');

// A shared track with no layouts can't take sessions that need a length.
$shBare = $a->insert('tracks', ['name' => 'Bare', 'timezone' => 'UTC', 'is_shared' => 1]);
$shOwn2 = $b->insert('tracks', ['name' => 'Bare', 'timezone' => 'UTC']);
$shOwn2L = $b->insert('track_layouts', ['track_id' => $shOwn2, 'name' => 'Full', 'length_km' => 3]);
$b->insert('track_sessions', ['asset_id' => $shCarB, 'layout_id' => $shOwn2L, 'starts_at' => '2026-10-06 14:00:00', 'laps' => 4]);
check(throws(fn () => Tracks::switchTo($b, Tracks::find($b, $shOwn2), Tracks::find($b, $shBare))), 'switch: refused when the shared track has no layouts for the sessions');
check(Tracks::find($b, $shOwn2) !== null, 'switch: the refused switch kept the team\'s track');
check(Tracks::sharedMatches($a, Tracks::find($a, $shBare)) === [], 'switch: a shared track matches nothing');

// ── Pickers: a shared track the team has copied gives way to the copy ──
$shCopy2 = Tracks::copy($b, Tracks::find($b, $shTrack));
$shPick = array_column($b->all('SELECT t.id FROM tracks t WHERE ' . Tracks::visible() . ' AND NOT (t.is_shared = 1 AND EXISTS (SELECT 1 FROM tracks c WHERE c.team_id = :team_id AND c.copied_from = t.id))'), 'id');
check(in_array($shCopy2, $shPick, true) && !in_array($shTrack, $shPick, true) && in_array($shBare, $shPick, true), 'pickers: the copy stands in for the shared track it came from');

// ── Through the app: who may change what ──
$shUser = function (string $team, string $email, bool $admin = false) {
	$uid = Uuid::v7();
	$now = gmdate('Y-m-d H:i:s');
	db()->insert('users', ['id' => $uid, 'email' => $email, 'name' => $email, 'password_hash' => 'x', 'is_site_admin' => $admin ? 1 : 0, 'created_at' => $now, 'updated_at' => $now]);
	db()->insert('team_members', ['id' => Uuid::v7(), 'team_id' => $team, 'user_id' => $uid, 'role' => 'engineer', 'created_at' => $now, 'updated_at' => $now]);
	$raw = bin2hex(random_bytes(32));
	db()->insert('user_sessions', ['id' => Uuid::v7(), 'user_id' => $uid, 'team_id' => $team, 'token_hash' => hash('sha256', $raw), 'ip_address' => '127.0.0.1', 'user_agent' => 't',
		'created_at' => $now, 'last_seen_at' => $now, 'expires_at' => gmdate('Y-m-d H:i:s', time() + 3600)]);
	return $raw;
};
$shCall = function (string $method, string $path, string $session, array $post = []) {
	Auth::reset();
	$_SERVER['HTTP_COOKIE'] = 'rw_session=' . $session;
	$server = [];
	if ($method === 'POST') {
		$post['_csrf'] = hash_hmac('sha256', 'csrf|' . hash('sha256', $session), app_key());
		$server['HTTP_X_CSRF_TOKEN'] = $post['_csrf'];
	}
	try {
		return \RaceWorks\Core\App::handle(new Request($method, $path, [], $post, $server));
	} catch (\RaceWorks\Core\HttpException $e) {
		return \RaceWorks\Core\Response::error($e->getMessage(), $e->status);
	}
};
$shAdmin = $shUser($teamA, 'sh-admin@example.com', true);
$shEngA = $shUser($teamA, 'sh-eng-a@example.com');
$shEngB = $shUser($teamB, 'sh-eng-b@example.com');

check($shCall('GET', '/tracks/' . $shTrack . '/edit', $shEngB)->status === 404, 'app: another team can\'t open a shared track\'s edit form');
check($shCall('GET', '/tracks/' . $shTrack . '/edit', $shEngA)->status === 403, 'app: its own team can\'t either, without being a RaceWorks admin');
$shForm = $shCall('GET', '/tracks/' . $shTrack . '/edit', $shAdmin);
check($shForm->status === 200 && str_contains($shForm->body, 'name="is_shared"') && !str_contains($shForm->body, 'name="notes"'), 'app: a RaceWorks admin edits it, with the Shared box and without the team\'s notes');
check(!str_contains($shCall('GET', '/tracks/new', $shEngA)->body, 'name="is_shared"') && str_contains($shCall('GET', '/tracks/new', $shAdmin)->body, 'name="is_shared"'), 'app: only a RaceWorks admin sees the Shared box');
check($shCall('GET', '/layouts/' . $shFull . '/edit', $shEngA)->status === 403 && $shCall('GET', '/layouts/' . $shFull . '/edit', $shAdmin)->status === 200, 'app: a shared track\'s layouts are changed only by a RaceWorks admin');
check($shCall('POST', '/tracks/' . $shTrack . '/sectors', $shEngB, [])->status === 403, 'app: another team can\'t save a shared track\'s sectors');
$shList = $shCall('GET', '/tracks', $shEngA)->body;
check(str_contains($shList, 'Road Atlanta') && str_contains($shList, '>Shared</span>'), 'app: the tracks list marks shared tracks');
$shListB = $shCall('GET', '/tracks', $shEngB)->body;
check(str_contains($shListB, 'Your copy of the shared Road Atlanta') && substr_count($shListB, '>Road Atlanta</a>') === 1, 'app: a team with a copy sees the copy, not the shared track too');
$shPage = $shCall('GET', '/tracks/' . $shBare, $shEngB)->body;
check(str_contains($shPage, 'Make my own copy') && str_contains($shPage, '/tracks/' . $shBare . '/team"') && !str_contains($shPage, '/edit"'), 'app: another team\'s shared track page offers a copy and its own details, not editing');
check(str_contains($shCall('GET', '/tracks/' . $shOwn2, $shEngB)->body, 'Use the shared track instead'), 'app: a team\'s own track with a shared namesake offers the switch');

// The team's own details for a shared track.
check($shCall('POST', '/tracks/' . $shBare . '/team', $shEngB, ['distance_from_base_km' => '100', 'drive_minutes_from_base' => '90', 'notes' => 'Bring rain tires'])->status === 303, 'app: a team saves its details for a shared track');
$shBareB = Tracks::find($b, $shBare);
check(abs((float) $shBareB['distance_from_base_km'] - 100) < 0.001 && (int) $shBareB['drive_minutes_from_base'] === 90 && $shBareB['notes'] === 'Bring rain tires', 'app: the details are saved in the team\'s units (team B uses km)');
check(Tracks::find($a, $shBare)['notes'] === null, 'app: another team doesn\'t see them');

// Copy and switch through the app.
$shCopied = $shCall('POST', '/tracks/' . $shBare . '/copy', $shEngB);
$shCopy3 = $b->value('SELECT id FROM tracks WHERE team_id = :team_id AND copied_from = :t', ['t' => $shBare]);
check($shCopied->status === 303 && $shCopy3 !== null && str_contains((string) ($shCopied->headers['Location'] ?? ''), $shCopy3), 'app: Make my own copy makes it and opens it');
check($shCall('POST', '/tracks/' . $shCopy3 . '/switch', $shEngB, ['shared' => $shBare])->status === 303 && Tracks::find($b, $shCopy3) === null, 'app: Use the shared track instead switches back');

// The admin's Shared box.
$shAdminForm = ['name' => 'Road Atlanta', 'short_name' => 'RA', 'timezone' => 'America/New_York'];
$b->update('events', $shEventB, ['track_id' => $shTrack, 'layout_id' => $shFull]);
$shUnshare = $shCall('POST', '/tracks/' . $shTrack . '/edit', $shAdmin, $shAdminForm);
check($shUnshare->status === 200 && str_contains($shUnshare->body, 'so it stays shared') && (int) db()->value('SELECT is_shared FROM tracks WHERE id = :id', ['id' => $shTrack]) === 1, 'app: an admin can\'t unshare a track other teams race at');
$shNew = $shCall('POST', '/tracks/new', $shAdmin, ['name' => 'Sebring', 'timezone' => 'America/New_York', 'notes' => 'Admin team note', 'is_shared' => '1']);
$shSebring = $a->value("SELECT id FROM tracks WHERE team_id = :team_id AND name = 'Sebring'");
check($shNew->status === 303 && (int) db()->value('SELECT is_shared FROM tracks WHERE id = :id', ['id' => $shSebring]) === 1 && Tracks::find($a, $shSebring)['notes'] === 'Admin team note' && Tracks::find($b, $shSebring)['notes'] === null, 'app: an admin adds a shared track; the admin team\'s notes stay its own');
check($shCall('POST', '/tracks/' . $shSebring . '/edit', $shAdmin, ['name' => 'Sebring', 'timezone' => 'America/New_York'])->status === 303
	&& (int) db()->value('SELECT is_shared FROM tracks WHERE id = :id', ['id' => $shSebring]) === 0 && Tracks::find($a, $shSebring)['notes'] === 'Admin team note', 'app: an admin unshares a track no other team uses; the notes come back to the row');
check($shCall('POST', '/tracks/' . $shTrack . '/delete', $shAdmin)->status === 303 && Tracks::find($a, $shTrack) !== null, 'app: a shared track other teams race at can\'t be deleted');
Auth::reset();
