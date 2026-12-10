/*
 * Cars closing: a control screen window, created by windows/competitors.js (RWCompetitorParts).
 */
(window.RWCompetitorParts = window.RWCompetitorParts || {})['cars-closing'] = function (P) {
	'use strict';
	var FR = P.FR, WV = P.WV, el = P.el, foot = P.foot, paceChipEl = P.paceChipEl;

	// ── Cars closing ────────────────────────────────────────────────────────

	function drawClosing(body, c) {
		var r = FR.closing(c.session, c.car, c.nowRace, { lapsLeft: c.lapsLeft, raceLaps: c.plan.finishLap || null });
		body.textContent = '';
		if (r.hidden) { body.appendChild(el('p', 'muted small', r.why)); return; }
		if (r.why) { body.appendChild(el('p', 'muted small', r.why)); return; }
		if (!r.cars.length) {
			body.appendChild(el('p', 'cw-calm', 'No one catches #' + c.car + ' within a lap.'));
		} else {
			var list = el('ul', 'closing-list');
			var vsSet = c.setFor('cars-closing');
			// The comparison set's cars first, each group still soonest first.
			(WV ? WV.first(r.cars, vsSet, function (x) { return x.car; }) : r.cars).forEach(function (x) {
				var inVs = vsSet.indexOf(x.car) >= 0;
				var li = el('li', 'closing-row' + (x.level ? ' closing-' + x.level : '') + (inVs ? ' closing-vs' : ''));
				var num = el('strong', 'mono', '#' + x.car);
				if (inVs) { num.title = 'In this window’s vs set'; }
				li.appendChild(num);
				li.appendChild(el('span', 'muted', x.cls));
				li.appendChild(el('span', 'mono', Math.max(Math.round(x.contactS), 0) + ' s'));
				var chipBox = el('span', 'closing-chip');
				chipBox.appendChild(paceChipEl(x.chip, [x.roadS.toFixed(1) + ' s back on the road', 'Contact in ' + Math.max(Math.round(x.contactS), 0) + ' s at our pace']));
				li.appendChild(chipBox);
				list.appendChild(li);
			});
			body.appendChild(list);
		}
		foot(body, 'cars-closing-help', ['Cars about to catch us, and the seconds to contact on the road.', 'Worked out from the latest line crossings and each car’s green pace.', 'Red: under 10 s. Amber: under 30 s.', 'Cars in this window’s vs set are listed first.', 'Hidden under a caution.'].concat(r.footnote || []));
	}

	return { drawClosing: drawClosing };
};
