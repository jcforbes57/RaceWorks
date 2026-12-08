/* Edit event → Red Mist event, for any series: suggests the Red Mist events that could be this event, from
 * Red Mist's list of live and recent events (RedMist.loadEvents, straight from the browser), ranked by date,
 * track and series (RedMist.suggest). Shown by itself when the field is empty, and on Suggest. Browse lists
 * the recent events of any organization (the picker beside it), for an event whose dates or names don't match.
 * Clicking one fills the field with its number; nothing is saved until the form is. */
(function () {
	'use strict';
	var button = document.getElementById('redmist-find');
	var field = document.getElementById('f_redmist_event');
	var msg = document.getElementById('redmist-find-msg');
	var list = document.getElementById('redmist-find-list');
	var browseButton = document.getElementById('redmist-browse');
	var orgSelect = document.getElementById('redmist-org');
	var note = document.getElementById('redmist-find-note');
	if (!button || !field || !window.RedMist) { return; }
	var RM = window.RedMist;

	// One read of Red Mist's list per minute and one probe per event, however often the form asks.
	var listCache = null;
	var probed = {};
	function events() {
		if (!listCache || Date.now() - listCache.at > 60000) {
			var p = RM.loadEvents(window.fetch.bind(window));
			listCache = { at: Date.now(), p: p };
			p.catch(function () { listCache = null; });
		}
		return listCache.p;
	}
	function probe(id) {
		if (!probed[id]) {
			probed[id] = RM.probe(window.fetch.bind(window), id);
			probed[id].catch(function () { delete probed[id]; });
		}
		return probed[id];
	}
	// Each look or browse bumps this; an answer from an older one is dropped.
	var turn = RM.latest();
	var noteTurn = RM.latest();

	function val(name) { var el = document.getElementById('f_' + name); return el ? el.value : ''; }
	/** A select's chosen option's words ('' for the blank one). */
	function chosen(name) {
		var el = document.getElementById('f_' + name);
		if (!el || el.tagName !== 'SELECT' || !el.value) { return ''; }
		var o = el.options[el.selectedIndex];
		return o ? o.textContent : '';
	}
	function say(text, cls) { msg.textContent = text; msg.className = 'small ' + (cls || 'muted'); }

	/** The events as buttons; each picks itself. twin: ids of events another organization timed the same day at the same track. */
	function show(events, twin) {
		twin = twin || {};
		events.forEach(function (ev) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'linkish';
			b.textContent = (ev.name || ev.org) + ' · ' + ev.org + ' · ' + ev.date + (ev.track ? ' · ' + ev.track : '') + ' · #' + ev.id + (twin[ev.id] && ev.orgId !== null ? ' · org ' + ev.orgId : '') +
				(ev.live ? ' · live now' : '') + (ev.private ? ' · needs an access code' : '') + (ev.why && ev.why.length ? ' · matches ' + ev.why.join(', ') : '');
			b.addEventListener('click', function () { pick(ev); });
			var row = document.createElement('div');
			row.appendChild(b);
			list.appendChild(row);
			// Two organizations' feeds of one weekend differ: a click says how big this one is, so the user can choose.
			if (twin[ev.id]) {
				var size = document.createElement('button');
				size.type = 'button';
				size.className = 'linkish small';
				size.textContent = ' size?';
				size.addEventListener('click', function () {
					size.disabled = true;
					size.textContent = ' …';
					probe(ev.id).then(function (info) {
						size.textContent = info ? ' (' + info.cars + ' cars, ' + info.sessions + ' session' + (info.sessions === 1 ? '' : 's') + ')' : ' (no session yet)';
					}).catch(function () { size.disabled = false; size.textContent = ' size?'; });
				});
				row.appendChild(size);
			}
		});
	}

	/** What the chosen event's feed carries (lead line, then what it lacks), under the list. */
	function describe(ev) {
		if (!note) { return; }
		note.textContent = '';
		var mine = noteTurn.take();
		probe(ev.id).then(function (info) {
			if (!noteTurn.current(mine)) { return; }
			var c = RM.capability(info);
			var lead = document.createElement('div');
			lead.textContent = c.lead;
			note.appendChild(lead);
			if (c.lacks.length) {
				var ul = document.createElement('ul');
				c.lacks.forEach(function (t) { var li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
				note.appendChild(ul);
			}
		}).catch(function () { note.textContent = ''; });
	}

	function look(quiet) {
		var mine = turn.take();
		list.textContent = '';
		if (!val('start_date')) { if (!quiet) { say('Set the event’s days first.'); } return; }
		say('Asking Red Mist…');
		events().then(function (events) {
			if (!turn.current(mine)) { return; }
			var found = RM.suggest(events, { start: val('start_date'), end: val('end_date'), track: chosen('track_id'), series: chosen('series_id') });
			if (!found.length) {
				say(quiet ? '' : 'No Red Mist event near these dates (Red Mist lists its live and most recent events only); browse by organization, or paste the link or number.');
				return;
			}
			say('Red Mist event' + (found.length > 1 ? 's that could be this one' : ' that could be this one') + ' (pick one to fill the field; saving the event keeps it):');
			show(found.slice(0, 6), RM.twins(events));
		}).catch(function () { say(quiet ? '' : 'Couldn’t read Red Mist’s list; paste the link or number.', 'warn-text'); });
	}

	/** Every recent event of the chosen organization (all of them when none is chosen), newest first. */
	function browse() {
		var mine = turn.take();
		list.textContent = '';
		say('Asking Red Mist…');
		events().then(function (events) {
			if (!turn.current(mine)) { return; }
			if (orgSelect && orgSelect.options.length <= 1) {
				RM.orgs(events).forEach(function (o) {
					var opt = document.createElement('option');
					opt.value = o.name;
					opt.textContent = o.name + ' (' + o.count + ')';
					orgSelect.appendChild(opt);
				});
			}
			var found = RM.browse(events, orgSelect ? orgSelect.value : '');
			say(found.length ? 'Red Mist’s recent events' + (orgSelect && orgSelect.value ? ' for ' + orgSelect.value : '') + ' (pick one to fill the field):' : 'Red Mist lists no events for that organization.');
			show(found.slice(0, 30), RM.twins(events));
		}).catch(function () { say('Couldn’t read Red Mist’s list; paste the link or number.', 'warn-text'); });
	}

	function pick(ev) {
		field.value = String(ev.id);
		list.textContent = '';
		describe(ev);
		say('Red Mist event ' + ev.id + ' chosen: ' + (ev.live ? 'live now.' : 'not live now (run sheets connect when it is).') + ' Save the event to keep it.');
	}

	button.addEventListener('click', function () { look(false); });
	if (browseButton) { browseButton.addEventListener('click', browse); }
	if (orgSelect) { orgSelect.addEventListener('change', browse); }
	field.addEventListener('input', function () { noteTurn.drop(); if (note) { note.textContent = ''; } });
	if (!String(field.value).trim()) { look(true); }
}());
