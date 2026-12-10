/*
 * Battle: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['battle'] = function (P) {
	'use strict';
	var FR = P.FR, el = P.el, foot = P.foot, hub = P.hub, lapText = P.lapText, note = P.note, paceChipEl = P.paceChipEl;

	// ── Battle ──────────────────────────────────────────────────────────────

	/** Our next stop window from the run sheet ({ earliest, latest } in laps), or null. */
	function ourWindow() {
		var sum = (hub.get('sheet') || {}).summary || {};
		var w = sum.windows && sum.windows.length ? sum.windows[0] : null;
		if (!w) { return null; }
		return { earliest: w.earliest, latest: sum.pitByLap !== null && sum.pitByLap !== undefined ? Math.min(w.latest, sum.pitByLap) : w.latest };
	}

	function drawBattle(body, c) {
		var b = FR.battle(c.session, c.car, c.setFor('battle'), { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null, ourWindow: c.car === c.ours ? ourWindow() : null, rivals: c.rivals });
		body.textContent = '';
		if (b.rows.length < 2) { note(body, 'No cars to compare with: pick a comparison set in the top bar.'); return; }
		var wrap = el('div', 'table-scroll');
		var t = el('table', 'grid battle-table');
		var head = el('tr');
		[['Car', ''], ['Gap', 'num'], ['Pace', ''], ['Last', 'num'], ['Driver', ''], ['Stops', 'num'], ['Since', 'num'], ['Call', '']]
			.forEach(function (h) { head.appendChild(el('th', h[1], h[0])); });
		var thead = el('thead');
		thead.appendChild(head);
		t.appendChild(thead);
		var tb = el('tbody');
		b.rows.forEach(function (r) {
			var tr = el('tr', r.us ? 'ft-us-row' : '');
			var name = el('td', 'mono', '#' + r.car + (r.cls && !r.us ? ' ' + r.cls : ''));
			name.title = r.name || '';
			tr.appendChild(name);
			tr.appendChild(el('td', 'num mono', r.us ? '' : window.RMonitor.fmtGap(r.gapS, r.gapLaps)));
			var paceCell = el('td', 'pace-cell');
			if (!r.us && r.pace) {
				var chipEl = paceChipEl(r.pace);
				if (chipEl) { paceCell.appendChild(chipEl); }
			}
			tr.appendChild(paceCell);
			tr.appendChild(el('td', 'num mono', lapText(r.lastS)));
			tr.appendChild(el('td', '', r.driver || ''));
			tr.appendChild(el('td', 'num', r.stops === null ? '' : String(r.stops)));
			tr.appendChild(el('td', 'num', r.sinceStop === null ? '' : (r.sinceKnown ? '' : '≥') + r.sinceStop));
			var call = el('td', 'battle-call');
			if (r.callout) {
				call.appendChild(el('span', 'call-chip call-' + r.callout.level, r.callout.label));
				if (r.pace && r.pace.catchLap !== null && (r.callout.kind === 'push' || r.callout.kind === 'defend')) {
					call.appendChild(el('span', 'muted small', (r.gapS < 0 ? ' on their tail by lap ' : ' on our tail by lap ') + r.pace.catchLap));
				}
				call.title = (r.pace && r.pace.call === r.callout.kind ? r.pace.reasons : [r.callout.why]).join('\n');
			}
			tr.appendChild(call);
			tb.appendChild(tr);
		});
		t.appendChild(tb);
		wrap.appendChild(t);
		body.appendChild(wrap);
		foot(body, 'battle-help', b.footnote.concat(c.lapsLeft === null ? 'No finish lap for this car: the window is 10 laps.' : 'Laps to the flag: ' + c.lapsLeft + ', from the sheet.'));
	}

	return { drawBattle: drawBattle, ourWindow: ourWindow };
};
