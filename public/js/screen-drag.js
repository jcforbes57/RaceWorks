/*
 * screen-drag.js: what the control screen shows while a window (a tab, or a whole group by its empty tab bar) is dragged.
 * The source is dimmed and named; dropping outside the dock says so; and thin orange lines at the dock's edges and on the
 * top edge of every docked group are drop zones that start a NEW ROW (or column): dockview's own targets only split a
 * group when the pointer is over its content, which a short group (a one-line timeline) barely has.
 *
 *   RWScreenDrag.attach({ getApi: function () { return dockviewApi | null }, dockEl, log, flash })
 */
(function (root) {
	'use strict';

	function attach(o) {
		var heights = {};   // group id -> height, as of the last dragstart
		var getApi = o.getApi, dockEl = o.dockEl, log = o.log || function () {}, flash = o.flash || function () {};
		var dragSource = null;   // { groupEl, group, panelId, whole }
		var dragHint = document.createElement('div');
		dragHint.className = 'drag-float-hint';
		dragHint.hidden = true;
		dragHint.textContent = 'Outside the dock: release to cancel. Shift-drag a tab to float it.';
		document.body.appendChild(dragHint);
		// Row and column drop zones: thin lines at the dock's edges and on the top edge of every docked group. Dropping a
		// window on one starts a new row (or column) there, which dockview's own targets cannot do for a short group.
		var rowZones = [];
		function zoneLabel(group) {
			// A window other than the one being dragged, so "above Timeline" names a window that stays there.
			var p = group.panels.filter(function (q) { return !dragSource || q.id !== dragSource.panelId; })[0] || group.activePanel;
			return p ? p.title || p.id : 'window';
		}
		function buildRowZones() {
			clearRowZones();
			var api = getApi();
			if (!api || !dragSource) { return; }
			var dock = dockEl.getBoundingClientRect();
			var src = dragSource.group;
			var lone = !dragSource.whole && src && src.panels.length === 1;
			var T = 7, E = 14;   // half the thickness of a line on a boundary, and of an edge strip
			function zone(rect, label, run) {
				var z = document.createElement('div');
				z.className = 'row-zone ' + (run.dir === 'left' || run.dir === 'right' ? 'v' : 'h');
				z.style.cssText = 'left:' + rect[0] + 'px;top:' + rect[1] + 'px;width:' + rect[2] + 'px;height:' + rect[3] + 'px';
				var l = document.createElement('span');
				l.textContent = label;
				z.appendChild(l);
				z._run = run;
				document.body.appendChild(z);
				rowZones.push(z);
			}
			var grid = api.groups.filter(function (g) { return g.api.location.type === 'grid' && g.element.isConnected; });
			grid.forEach(function (g) {
				if (lone && g === src) { return; }
				var r = g.element.getBoundingClientRect();
				var atTop = r.top <= dock.top + 3;
				var full = r.width >= dock.width - 6;
				if (atTop && full) { return; }   // the dock's own top edge covers it
				zone([r.left, r.top - T, r.width, 2 * T], (full ? 'New row above ' : 'New split above ') + zoneLabel(g), { ref: g, dir: 'above' });
			});
			zone([dock.left, dock.top, dock.width, E], 'New row at the top', { dir: 'above' });
			zone([dock.left, dock.bottom - E, dock.width, E], 'New row at the bottom', { dir: 'below' });
			zone([dock.left, dock.top + E, E, dock.height - 2 * E], 'New column at the left', { dir: 'left' });
			zone([dock.right - E, dock.top + E, E, dock.height - 2 * E], 'New column at the right', { dir: 'right' });
			dragRowsHint.hidden = false;
		}
		function clearRowZones() {
			rowZones.forEach(function (z) { z.remove(); });
			rowZones = [];
			dragRowsHint.hidden = true;
		}
		var dragRowsHint = document.createElement('div');
		dragRowsHint.className = 'drag-float-hint drag-rows-hint';
		dragRowsHint.hidden = true;
		dragRowsHint.textContent = 'Drop on an orange line to start a new row or column';
		document.body.appendChild(dragRowsHint);
		/** Move the window being dragged into a new group made at a zone. */
		function dropOnZone(z, src) {
			var api = getApi();
			if (!api || !src || !z || !z._run) { return; }
			var group = src.group;
			if (!group || !group.element.isConnected) { return; }
			var opts = { direction: z._run.dir };
			if (z._run.ref) { opts.referenceGroup = z._run.ref; }
			var r = group.element.getBoundingClientRect();
			// A new row is as tall as the window it holds was, a new column as wide (but not wider than a third of the dock).
			if (z._run.dir === 'above' || z._run.dir === 'below') { opts.initialHeight = Math.max(60, Math.round(r.height)); } else { opts.initialWidth = Math.max(240, Math.min(Math.round(r.width), Math.round(dockEl.clientWidth / 3))); }
			var made = api.addGroup(opts);
			var moving = src.whole || !src.panelId ? group.panels.slice() : [api.getPanel(src.panelId)];
			moving.forEach(function (p) { if (p) { p.api.moveTo({ group: made, position: 'center' }); } });
			if (o.onSplit) { setTimeout(function () { o.onSplit(made, z._run.dir, z._run.ref); }, 0); }
		}
		document.addEventListener('dragover', function (e) {
			if (!dragSource || !rowZones.length) { return; }
			var z = e.target.closest && e.target.closest('.row-zone');
			rowZones.forEach(function (o) { o.classList.toggle('over', o === z); });
			if (z) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
		}, true);
		function endDrag() {
			clearRowZones();
			document.body.classList.remove('drag-float');
			dragHint.hidden = true;
			Array.prototype.forEach.call(document.querySelectorAll('.drag-source-mark'), function (m) { m.remove(); });
		}
		document.addEventListener('dragstart', function (e) {
			var api = getApi();
			var t = api && e.target && e.target.closest ? e.target.closest('.dv-tab, .dv-void-container') : null;
			var gv = t && dockEl.contains(t) ? t.closest('.dv-groupview') : null;
			if (!gv) { return; }
			var grp = api.groups.filter(function (g) { return g.element === gv; })[0];
			var panel = null;
			if (t.classList.contains('dv-tab') && grp) {
				var txt = t.textContent.trim();
				panel = grp.panels.filter(function (q) { return (q.title || q.id) === txt; })[0] || grp.activePanel;
			} else if (grp) { panel = grp.activePanel; }
			// The groups' heights before anything moves: a drop that splits a group is sized against them.
			heights = {};
			api.groups.forEach(function (g) { heights[g.id] = g.api.height; });
			dragSource = { groupEl: gv, group: grp, panelId: panel ? panel.id : null, whole: !t.classList.contains('dv-tab') };
			// Built after the drag has begun: changing the page inside dragstart can cancel it.
			setTimeout(buildRowZones, 0);
			// The windows draw in an overlay above their group, so the mark is its own element over the group's box.
			var r = gv.getBoundingClientRect();
			var mark = document.createElement('div');
			mark.className = 'drag-source-mark';
			mark.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
			mark.setAttribute('data-label', 'Moving: ' + (panel ? panel.title || panel.id : 'window'));
			document.body.appendChild(mark);
		}, true);
		document.addEventListener('dragover', function (e) {
			if (!dragSource) { return; }
			var r = dockEl.getBoundingClientRect();
			var out = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
			document.body.classList.toggle('drag-float', out);
			dragHint.hidden = !out;
		}, true);
		// A drop can move the dragged tab out of the page, so its dragend never arrives: the drop ends the drag too.
		function finishDrag(e) {
			var src = dragSource;
			var zone = e && e.type === 'drop' && e.target.closest ? e.target.closest('.row-zone') : null;
			if (zone) { e.preventDefault(); e.stopPropagation(); }
			dragSource = null;
			endDrag();
			var api = getApi();
			if (!src || !api) { return; }
			if (zone) { try { dropOnZone(zone, src); } catch (err) { log('new row not made (' + err.message + ')'); } }
			// The layout settles a moment after the drop: pulse the window where it is now.
			setTimeout(function () { var a = getApi(); var p = src.panelId && a && a.getPanel(src.panelId); if (p) { flash(p.group); } }, 250);
		}
		document.addEventListener('dragend', finishDrag, true);
		document.addEventListener('drop', finishDrag, true);
		/**
		 * Size a group that a drop split off ref: the others keep the heights they had when the drag began, the new
		 * group gets size.height, and ref takes what is left of its own height and of the row the moved window left
		 * (a group that no longer exists).
		 */
		function settle(group, ref, size) {
			var api = getApi();
			if (!api || !group || !size) { return; }
			var gone = 0;
			Object.keys(heights).forEach(function (id) { if (!api.groups.some(function (g) { return g.id === id; })) { gone += heights[id]; } });
			api.groups.forEach(function (g) {
				if (g === group || g === ref || heights[g.id] === undefined || g.api.location.type !== 'grid') { return; }
				g.api.setSize({ height: heights[g.id] });
			});
			if (size.min) { group.api.setConstraints({ minimumHeight: size.min }); }
			group.api.setSize({ height: size.height });
			if (ref && heights[ref.id] !== undefined && size.height) { ref.api.setSize({ height: heights[ref.id] + gone - size.height }); }
		}
		return { heights: function () { return heights; }, settle: settle };
	}

	root.RWScreenDrag = { attach: attach };
}(typeof window !== 'undefined' ? window : this));
