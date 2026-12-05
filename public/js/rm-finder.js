/* Edit event → Race Monitor race → Find: lists the Race Monitor races that could be this event's
 * (from /race-monitor/find, which reads race-monitor.com/Live); clicking one fills the field with its
 * number. Nothing is saved until the form is. After a pick it asks Race Monitor whether the race is
 * live, as field-timing.js does. */
(function () {
	'use strict';
	var button = document.getElementById('rm-find');
	var field = document.getElementById('f_race_monitor_race');
	var msg = document.getElementById('rm-find-msg');
	var list = document.getElementById('rm-find-list');
	if (!button || !field) { return; }
	var API = 'https://api.race-monitor.com';

	function val(name) { var el = document.getElementById('f_' + name); return el ? el.value : ''; }
	function say(text, cls) { msg.textContent = text; msg.className = 'small ' + (cls || 'muted'); }

	button.addEventListener('click', function () {
		list.textContent = '';
		say('Looking…');
		var qs = '?start=' + encodeURIComponent(val('start_date')) + '&end=' + encodeURIComponent(val('end_date')) +
			'&track_id=' + encodeURIComponent(val('track_id')) + '&series_id=' + encodeURIComponent(val('series_id'));
		fetch(button.getAttribute('data-url') + qs, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
			.then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
			.then(function (res) {
				if (!res.ok) { say(res.d.error || 'Couldn’t read Race Monitor’s list; paste the link or number.', 'warn-text'); return; }
				var races = res.d.races || [];
				say(races.length ? 'Pick the race:' : 'No Race Monitor race overlaps these dates; paste the link or number.');
				races.forEach(function (race) {
					var b = document.createElement('button');
					b.type = 'button';
					b.className = 'linkish';
					b.textContent = race.name + ' · ' + race.when + ' · #' + race.id + (race.best ? ' · best match' : '');
					b.addEventListener('click', function () { pick(race); });
					var row = document.createElement('div');
					row.appendChild(b);
					list.appendChild(row);
				});
			})
			.catch(function () { say('Couldn’t read Race Monitor’s list; paste the link or number.', 'warn-text'); });
	});

	function pick(race) {
		field.value = race.id;   // the bare number: a link would start with https://, which some hosts' filters refuse in a form
		list.textContent = '';
		say('Race ' + race.id + ' chosen (save the event to keep it). Asking Race Monitor…');
		fetch(API + '/Info/WebRaceList?accountID=&seriesID=&raceID=' + encodeURIComponent(race.id) + '&t=' + Date.now())
			.then(function (r) { if (!r.ok) { throw new Error(r.status); } return r.json(); })
			.then(function (d) {
				var host = String(location.hostname).toLowerCase();
				var allowed = !d.Restrictions || d.Restrictions.split(';').some(function (h) { return h && h.toLowerCase() === host; });
				var live = (d.CurrentRaces || []).some(function (x) { return x.ReceivingData; });
				if (!allowed) {
					say('Race ' + race.id + ': Race Monitor limits this race’s live timing to approved sites, so RaceWorks can’t show it.', 'warn-text');
				} else {
					say('Race ' + race.id + ': ' + (live ? 'live now on Race Monitor.' : 'not live yet (RaceWorks connects when a session starts).') + ' Save the event to keep it.');
				}
			})
			.catch(function () { say('Race ' + race.id + ' chosen (couldn’t ask Race Monitor if it’s live). Save the event to keep it.'); });
	}
}());
