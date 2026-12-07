/*
 * screen.js: the run sheet's control screen (/strategy/{id}/screen).
 *
 * The run sheet's windows (public/js/sheet-windows.js) in a dock
 * (dockview-core, public/vendor/dockview): tabs, splits, floating windows,
 * pop-outs to another monitor, collapse, maximise. Ctrl-K or Cmd-K (or "Windows")
 * opens the palette: every window with where it is (docked, tab with X,
 * floating, collapsed, closed); choosing one shows and focuses it, or opens it.
 * Right-clicking a tab bar opens the "Open window" menu. While a tab is dragged
 * the dock shows where it came from and where it will land; a drop pulses it.
 * Layouts are presets (public/js/screen-layouts.js), each kept per person as
 * arranged (user_prefs "sheet-screen"); Reset puts the preset back.
 *
 * The Summary window (id "boxes") has a "Cards…" control, in its tab bar and
 * its tab's menu: which cards show and in what order, kept as prefs.cards.
 * A preset sizes it to its cards when built, until the person drags a border.
 *
 * Above the dock: the sheet's status strip, the focus car and comparison set
 * (public/js/screen-focus.js; the Field and Rivals windows mark them), and
 * the alert strip (public/js/screen-alerts.js).
 *
 * Phones (narrow screens) get no dock: the preset's windows stacked, one open
 * at a time, data entry windows first.
 *
 * The page polls the sheet and opens its timing connection like the long
 * page (strategy.js, field-timing.js); the windows read the page's hub
 * (public/js/sheet-hub.js), which pop-outs share.
 */
(function () {
	'use strict';
	var bootEl = document.getElementById('strategy-boot');
	var dockEl = document.getElementById('screen-dock');
	if (!bootEl || !dockEl || !window.RWWindows || !window.RWHub || !window.RWScreenLayouts) { return; }
	var boot = JSON.parse(bootEl.textContent);
	var W = window.RWWindows, L = window.RWScreenLayouts, A = window.RWScreenAlerts, F = window.RWScreenFocus, S = window.RWStrategy;
	var DV = window['dockview-core'];
	var hub = window.RWHub.forSheet(boot.planId);
	var mode = boot.plan.mode || 'race';
	var park = document.getElementById('window-park');
	var phoneEl = document.getElementById('screen-phone');
	var $ = function (id) { return document.getElementById(id); };

	function log(msg) { if (window.console) { console.warn(new Date().toISOString() + ' screen: ' + msg); } }

	// The windows this sheet has: registered for its mode, with a panel on the page.
	var defs = W.list(mode).filter(function (d) { return W.rootOf(d.id); });
	var have = defs.map(function (d) { return d.id; });
	var entryIds = defs.filter(function (d) { return d.entry; }).map(function (d) { return d.id; });
	function title(id) { var d = W.get(id); return d ? d.title : id; }

	var ftBoot = (function () { var el = $('field-timing-boot'); try { return el ? JSON.parse(el.textContent) : null; } catch (e) { return null; } })();
	var ourCar = ftBoot && ftBoot.car ? String(ftBoot.car) : '';

	// ── The saved layout ────────────────────────────────────────────────────
	var prefs = L.read(boot.screen);
	var saveTimer = null;
	var layoutSave = null;   // the server's refusal of the last save, for the alert strip
	function save() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(function () {
			if (!window.RW || !boot.me) { return; }
			window.RW.postJSON('/me/prefs/sheet-screen', { layout: L.fit(prefs) })
				.then(function () { layoutSave = null; paintAlerts(); })
				.catch(function (e) {
					log('layout not saved (' + (e && e.status) + ')');
					// Offline is the connection alert's; a refusal is the layout's own.
					layoutSave = e && e.status ? { status: e.status } : null;
					paintAlerts();
				});
		}, 1500);
	}

	// ── What an empty window says (screen-layouts.js has the words) ──
	/** The empty-state paragraph for a window: a line saying where its data comes from, and a button or link that fills it. */
	function emptyNote(id) {
		var x = L.empty(id);
		var e = x ? [x.text, x.label, x.action] : null;
		var p = document.createElement('p');
		p.className = 'dock-empty empty';
		p.appendChild(document.createTextNode(title(id) + ': ' + (e ? e[0] : 'fills in when the sheet has data for it.') + ' '));
		if (e && e[1]) {
			var a = document.createElement(e[2].charAt(0) === '/' ? 'a' : 'button');
			a.className = 'dock-empty-act';
			a.textContent = e[1];
			if (e[2].charAt(0) === '/') { a.href = e[2]; a.target = '_blank'; a.rel = 'noopener'; } else { a.type = 'button'; a.addEventListener('click', function () { addWindow(e[2]); }); }
			p.appendChild(a);
		}
		return p;
	}

	// ── A window's frame: the panel, and a note while the panel has nothing to show ──
	function frame(id) {
		var el = document.createElement('div');
		el.className = 'dock-body';
		el.setAttribute('data-dock', id);
		var d = W.get(id);
		if (d && d.wrap) { el.classList.add(d.wrap); }
		el.appendChild(emptyNote(id));
		return el;
	}
	// A collapsible panel (<details>) opens in its window, and closes when the window does: some draw only while open.
	function open(id, el) {
		var root = W.mount(id, el, hub);
		if (root && root.tagName === 'DETAILS' && !root.open) { root.open = true; }
		decorate();
	}
	function close(id) {
		var root = W.rootOf(id);
		W.unmount(id, park);
		if (root && root.tagName === 'DETAILS') { root.open = false; }
	}

	// Some windows lay out by their size (the timeline's labels, the lap list's scroll): redraw them after a resize.
	var resizeTimer = null;
	function redrawSized() {
		clearTimeout(resizeTimer);
		resizeTimer = setTimeout(function () {
			['timeline', 'laps'].forEach(function (id) {
				if (W.isMounted(id)) { W.get(id).render(W.rootOf(id), hub); }
			});
		}, 200);
	}

	// ── Phones: the preset's windows stacked, one open at a time ───────────
	var phone = window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };
	var api = null;

	function buildPhone() {
		dropPhone();
		phoneEl.hidden = false;
		dockEl.hidden = true;
		var order = L.phoneOrder(prefs.active, have, entryIds);
		order.forEach(function (id, i) {
			var sec = document.createElement('section');
			sec.className = 'phone-win';
			sec.setAttribute('data-win', id);
			var head = document.createElement('button');
			head.type = 'button';
			head.className = 'phone-head';
			head.textContent = title(id);
			head.setAttribute('aria-expanded', 'false');
			var body = frame(id);
			body.hidden = true;
			if (id === 'boxes' && cardsAvailable()) {
				var pc = document.createElement('button');
				pc.type = 'button';
				pc.className = 'btn btn-s phone-cards';
				pc.textContent = 'Cards…';
				pc.addEventListener('click', function () { openCards(pc); });
				body.insertBefore(pc, body.firstChild);
			}
			head.addEventListener('click', function () { showPhone(id); });
			sec.appendChild(head);
			sec.appendChild(body);
			phoneEl.appendChild(sec);
			if (i === 0) { showPhone(id); }
		});
	}
	function showPhone(id) {
		Array.prototype.forEach.call(phoneEl.querySelectorAll('.phone-win'), function (sec) {
			var win = sec.getAttribute('data-win');
			var body = sec.querySelector('.dock-body');
			var on = win === id && body.hidden;
			if (!on && !body.hidden) { close(win); body.hidden = true; }
			if (on) { body.hidden = false; open(win, body); }
			sec.querySelector('.phone-head').setAttribute('aria-expanded', on ? 'true' : 'false');
			sec.classList.toggle('open', on);
		});
	}

	// ── The dock ────────────────────────────────────────────────────────────

	function popoutOptions() {
		return {
			popoutUrl: dockEl.getAttribute('data-popout') || undefined,
			onDidOpen: function (e) { W.addDocument(e.window.document); },
			onWillClose: function (e) { W.removeDocument(e.window.document); }
		};
	}

	/** The buttons on each group's tab bar: collapse, float, pop out, maximise. */
	function groupActions(group) {
		var el = document.createElement('div');
		el.className = 'dock-actions';
		var params = null;
		var saved = null;
		function btn(label, tip, fn) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = 'dock-act';
			b.textContent = label;
			b.title = tip;
			b.addEventListener('click', function (e) { e.stopPropagation(); fn(b); });
			el.appendChild(b);
			return b;
		}
		var cardsBtn = btn('Cards…', 'Choose which summary cards show, and their order', function (b) { openCards(b); });
		cardsBtn.classList.add('dock-act-text');
		cardsBtn.hidden = true;
		btn('▁', 'Collapse to its tabs / open again', function (b) {
			var g = params.group;
			var collapsed = g.element.classList.toggle('dock-collapsed');
			b.textContent = collapsed ? '▔' : '▁';
			if (g.api.location.type !== 'grid') { return; }
			if (collapsed) {
				saved = g.api.height;
				g.api.setSize({ height: 36 });
			} else if (saved) {
				g.api.setSize({ height: saved });
			}
		});
		btn('⧉', 'Float over the dock', function () {
			if (params.group.api.location.type === 'grid') { params.containerApi.addFloatingGroup(params.group); }
		});
		btn('↗', 'Pop out into its own window (another monitor)', function () {
			params.containerApi.addPopoutGroup(params.group, popoutOptions());
		});
		btn('⛶', 'Maximise / restore', function () {
			var g = params.group;
			if (g.api.isMaximized()) { g.api.exitMaximized(); } else { g.api.maximize(); }
		});
		var subs = [];
		function showCards() {
			var a = params && params.group.activePanel;
			cardsBtn.hidden = !(a && a.id === 'boxes' && cardsAvailable());
		}
		return {
			element: el,
			init: function (p) {
				params = p;
				subs.push(p.group.api.onDidActivePanelChange(showCards), p.containerApi.onDidLayoutChange(showCards));
				showCards();
			},
			dispose: function () { subs.forEach(function (d) { d.dispose(); }); }
		};
	}

	/** Where a window is: { open, location, others, collapsed } (screen-layouts.js turns it into words). */
	function windowInfo(id) {
		if (!api) { return { open: W.isMounted(id), location: 'grid', others: [] }; }
		var p = api.getPanel(id);
		if (!p) { return { open: false }; }
		return {
			open: true, location: p.group.api.location.type,
			others: p.group.panels.filter(function (q) { return q.id !== id; }).map(function (q) { return q.title || q.id; }),
			collapsed: p.group.element.classList.contains('dock-collapsed')
		};
	}
	/** Bring an open window into view and focus it: open its tab, undo a collapse, focus a pop-out, and pulse it. */
	function reveal(id) {
		if (!api) { return showPhone(id); }
		var p = api.getPanel(id);
		if (!p) { return addWindow(id); }
		var g = p.group;
		p.api.setActive();
		if (g.element.classList.contains('dock-collapsed')) {
			var b = g.element.querySelector('.dock-act[title^="Collapse"]');
			if (b) { b.click(); }
		}
		if (g.api.location.type === 'popout' && g.element.ownerDocument.defaultView) { g.element.ownerDocument.defaultView.focus(); }
		flash(g);
	}
	/** Pulse a group so the eye finds where a window landed or was found (a frame over its box: the windows draw in an overlay above it). */
	function flash(g) {
		if (!g || !g.element || !g.element.isConnected) { return; }
		var r = g.element.getBoundingClientRect();
		if (g.element.ownerDocument !== document || !r.width) { return; }
		var m = document.createElement('div');
		m.className = 'dock-flash';
		m.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
		document.body.appendChild(m);
		setTimeout(function () { m.remove(); }, 1500);
	}

	// ── Dragging a window: say where it came from and where it will go ───────
	var dragSource = null;   // { groupEl, panelId }
	var dragHint = document.createElement('div');
	dragHint.className = 'drag-float-hint';
	dragHint.hidden = true;
	dragHint.textContent = 'Outside the dock: release to cancel. Shift-drag a tab to float it.';
	document.body.appendChild(dragHint);
	function endDrag() {
		document.body.classList.remove('drag-float');
		dragHint.hidden = true;
		Array.prototype.forEach.call(document.querySelectorAll('.drag-source-mark'), function (m) { m.remove(); });
	}
	document.addEventListener('dragstart', function (e) {
		var t = api && e.target && e.target.closest ? e.target.closest('.dv-tab, .dv-void-container') : null;
		var gv = t && dockEl.contains(t) ? t.closest('.dv-groupview') : null;
		if (!gv) { return; }
		var grp = api.groups.filter(function (g) { return g.element === gv; })[0];
		var panel = null;
		if (t.classList.contains('dv-tab') && grp) {
			var txt = t.textContent.trim();
			panel = grp.panels.filter(function (q) { return (q.title || q.id) === txt; })[0] || grp.activePanel;
		} else if (grp) { panel = grp.activePanel; }
		dragSource = { groupEl: gv, panelId: panel ? panel.id : null };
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
	function finishDrag() {
		var src = dragSource;
		dragSource = null;
		endDrag();
		if (!src || !api) { return; }
		// The layout settles a moment after the drop: pulse the window where it is now.
		setTimeout(function () { var p = src.panelId && api && api.getPanel(src.panelId); if (p) { flash(p.group); } }, 250);
	}
	document.addEventListener('dragend', finishDrag, true);
	document.addEventListener('drop', finishDrag, true);

	function addWindow(id, near) {
		if (!api) { return showPhone(id); }
		var p = api.getPanel(id);
		if (p) { reveal(id); return; }
		var ref = near || (api.activePanel ? api.activePanel.id : null);
		api.addPanel({ id: id, component: id, title: title(id), position: ref && api.getPanel(ref) ? { referencePanel: ref, direction: 'within' } : undefined });
	}

	// ── The Summary window: its cards, and its size ────────────────────────
	// Race sheets have the six cards (sheet-layout.js's BOXES); the other modes' read-out is a plain list of figures.
	function cardsAvailable() { return mode === 'race' && !!window.RWLayout && !!window.RWLayout.cardsEditor && have.indexOf('boxes') >= 0; }
	function applyCards() {
		if (!cardsAvailable() || !prefs.cards) { return; }
		window.RWLayout.useCards(prefs.cards);
	}

	var userSized = false;   // the person dragged a border: the window keeps what they made it
	function boxesHeight() { var p = api && api.getPanel('boxes'); return p && p.group.api.location.type === 'grid' ? p.group.api.height : null; }
	function setSized(id, on) {
		var list = (prefs.sized || []).filter(function (k) { return k !== id; });
		if (on) { list.push(id); }
		if (list.length) { prefs.sized = list; } else { delete prefs.sized; }
	}
	// A border drag suspends the fit; one that changes the Summary's height keeps it that height, saved with the layout.
	document.addEventListener('pointerdown', function (e) {
		if (!(e.target.closest && e.target.closest('.dv-sash'))) { return; }
		var was = userSized, before = boxesHeight();
		userSized = true;
		var done = function () {
			document.removeEventListener('pointerup', done, true);
			var after = boxesHeight();
			if (before !== null && after !== null && L.needsFit(before, after)) { setSized(prefs.active, true); save(); } else { userSized = was; }
		};
		document.addEventListener('pointerup', done, true);
	}, true);
	var fitTimer = null;
	var fitGrowOnly = false;   // a restored layout: a Summary taller than its window grows to its cards, but is never shrunk
	var fitWatch = null;       // the observer that keeps the Summary at its cards' height while their lines come and go
	function stopFit() { clearInterval(fitTimer); fitTimer = null; }
	/** Set the Summary's group to its cards' height now. */
	function fitSummary() {
		if (!api || userSized) { return false; }
		var p = api.getPanel('boxes');
		var root = $('readout');
		if (!p || !root || !root.children.length || p.group.api.location.type !== 'grid') { return false; }
		var body = root.closest('.dock-body');
		var head = p.group.element.querySelector('.dv-tabs-and-actions-container');
		var cs = body ? window.getComputedStyle(body) : null;
		var chrome = (head ? head.offsetHeight : 36) + (cs ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 22) + 2;
		var want = L.fitHeight(root.offsetHeight, chrome, dockEl.clientHeight * 0.6);
		if (fitGrowOnly && want <= p.group.api.height) { return true; }
		if (L.needsFit(p.group.api.height, want)) { p.group.api.setSize({ height: want }); }
		return true;
	}
	/**
	 * Fit the Summary's group to its cards once they have drawn, and again whenever their height changes (a card's
	 * lower lines appear when its data arrives), until the person drags a border.
	 */
	function watchFit() {
		stopFit();
		var until = Date.now() + 4000;
		fitTimer = setInterval(function () {
			if (userSized || Date.now() > until) { return stopFit(); }
			fitSummary();
		}, 150);
		var root = $('readout');
		if (root && !fitWatch && window.ResizeObserver) {
			fitWatch = new ResizeObserver(function () { fitSummary(); });
			fitWatch.observe(root);
		}
	}

	var cardsPop = null, cardsAnchor = null;
	function closeCards() {
		if (!cardsPop) { return; }
		cardsPop.remove();
		cardsPop = null;
		document.removeEventListener('click', outsideCards, true);
		document.removeEventListener('keydown', escCards, true);
	}
	function outsideCards(e) { if (cardsPop && !cardsPop.contains(e.target) && !(e.target.closest && e.target.closest('.dock-act-text, .phone-cards'))) { closeCards(); } }
	function escCards(e) { if (e.key === 'Escape') { closeCards(); } }
	/** The cards list, in a small panel under the control that opened it. */
	function openCards(anchor) {
		if (!cardsAvailable()) { return; }
		var again = !!cardsPop && cardsAnchor === anchor;
		closeCards();
		if (again) { return; }
		cardsAnchor = anchor;
		var RL = window.RWLayout;
		var pop = document.createElement('div');
		pop.className = 'cards-pop';
		pop.setAttribute('role', 'dialog');
		pop.setAttribute('aria-label', 'Summary cards');
		var h = document.createElement('div');
		h.className = 'cards-pop-head';
		h.textContent = 'Summary cards';
		pop.appendChild(h);
		var note = document.createElement('p');
		note.className = 'muted small';
		note.textContent = 'Tick the cards to show; drag, or use the arrows, to reorder.';
		pop.appendChild(note);
		pop.appendChild(RL.cardsEditor(RL.cards(RL.current()), function (list) {
			prefs.cards = list.filter(function (c) { return c.on; }).map(function (c) { return c.key; });
			RL.useCards(prefs.cards);
			save();
			if (!userSized) { watchFit(); }
		}));
		var row = document.createElement('div');
		row.className = 'cards-pop-foot';
		[['Default', function () {
			delete prefs.cards;
			RL.useDefault();
			save();
			closeCards();
			cardsAnchor = null;
			openCards(anchor);
			if (!userSized) { watchFit(); }
		}], ['Done', closeCards]].forEach(function (b) {
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'btn btn-s';
			btn.textContent = b[0];
			btn.addEventListener('click', b[1]);
			row.appendChild(btn);
		});
		pop.appendChild(row);
		document.body.appendChild(pop);
		var r = anchor ? anchor.getBoundingClientRect() : { left: 20, bottom: 60 };
		placeFloating(pop, r.left, r.bottom + 4);
		cardsPop = pop;
		document.addEventListener('click', outsideCards, true);
		document.addEventListener('keydown', escCards, true);
		var first = pop.querySelector('input');
		if (first) { first.focus(); }
	}

	function build(presetId) {
		api.clear();
		var steps = L.plan(presetId, have);
		steps.forEach(function (s) {
			api.addPanel({ id: s.id, component: s.id, title: title(s.id), position: s.ref ? { referencePanel: s.ref, direction: s.where } : undefined });
		});
		// Sizes the preset asks for (the header boxes and timeline are short).
		steps.forEach(function (s) {
			var size = L.size(presetId, s.id);
			var p = size && api.getPanel(s.id);
			if (p && p.group.api.location.type === 'grid') { p.group.api.setSize(size); }
		});
		if (steps.length) { api.getPanel(steps[0].id).api.setActive(); }
		// The Summary takes the height of its cards, not the preset's guess.
		userSized = false;
		fitGrowOnly = false;
		if ((prefs.sized || []).indexOf(presetId) >= 0) { setSized(presetId, false); save(); }
		if (steps.some(function (s) { return L.fitsContent(s.id); })) { watchFit(); }
	}

	function load(presetId) {
		var dock = prefs.docks[presetId];
		var wins = dock ? L.dockWindows(dock) : [];
		if (dock && wins.length && wins.every(function (id) { return have.indexOf(id) >= 0; })) {
			try {
				api.fromJSON(L.restorable(dock));
				api.panels.forEach(function (p) { var t = title(p.id); if (t && p.title !== t) { p.api.setTitle(t); } });
				// A Summary still at the height the preset gave it has not been sized by hand: it takes its cards' height.
				userSized = (prefs.sized || []).indexOf(presetId) >= 0;
				var bp = api.getPanel('boxes'), want = L.size(presetId, 'boxes');
				if (!userSized && bp && want && bp.group.api.location.type === 'grid') {
					// Sized by hand (prefs.sized): kept, and it scrolls. Otherwise at the preset's height it follows its
					// cards, and at another height (saved before the cards were measured) it only grows when cut off.
					fitGrowOnly = L.needsFit(bp.group.api.height, want.height);
					watchFit();
				}
				return;
			} catch (e) {
				log('saved layout "' + presetId + '" could not be restored (' + e.message + '); using the preset');
			}
		}
		build(presetId);
	}

	var restoring = false;
	function keepLayout() {
		if (restoring || !api) { return; }
		try { prefs.docks[prefs.active] = api.toJSON(); } catch (e) { log('layout not read: ' + e.message); return; }
		save();
	}

	function buildDock() {
		dockEl.hidden = false;
		phoneEl.hidden = true;
		api = DV.createDockview(dockEl, {
			theme: DV.themeDark,
			className: 'rw-dock',
			defaultRenderer: 'always',
			popoutUrl: dockEl.getAttribute('data-popout') || undefined,
			createComponent: function (o) {
				var el = frame(o.name);
				return {
					element: el,
					init: function () { open(o.name, el); },
					dispose: function () { close(o.name); }
				};
			},
			createRightHeaderActionComponent: groupActions,
			getTabContextMenuItems: function (o) {
				var items = ['close', 'float', 'popout', 'maximize', 'separator'];
				if (o && o.panel && o.panel.id === 'boxes' && cardsAvailable()) {
					items.push({ label: 'Cards…', action: function () { openCards(o.event && o.event.target ? o.event.target : null); } });
				}
				return items.concat([{ label: 'Add window…', action: function () { palette.show(); } }]);
			}
		});
		restoring = true;
		load(prefs.active);
		restoring = false;
		api.onDidLayoutChange(function () { keepLayout(); redrawSized(); });
		api.onDidAddPopoutGroup(function (p) { if (p && p.window) { W.addDocument(p.window.document); } });
		api.onDidRemovePopoutGroup(function (p) { if (p && p.window) { W.removeDocument(p.window.document); } });
	}
	window.addEventListener('resize', redrawSized);

	function dropPhone() {
		Array.prototype.slice.call(phoneEl.querySelectorAll('.phone-win')).forEach(function (sec) { close(sec.getAttribute('data-win')); sec.remove(); });
		phoneEl.hidden = true;
	}
	function dropDock() {
		keepLayout();
		restoring = true;
		try { api.dispose(); } finally { restoring = false; }
		api = null;
		dockEl.textContent = '';
		dockEl.hidden = true;
	}

	/**
	 * Across the phone width: the other view, built in place. The windows'
	 * elements move rather than redraw, so typed values stay; the field that
	 * had focus gets it back.
	 */
	function switchView() {
		var had = document.activeElement;
		var caret = had && typeof had.selectionStart === 'number' ? [had.selectionStart, had.selectionEnd] : null;
		if (phone.matches && api) {
			dropDock();
			buildPhone();
			// The window the cursor was in opens on the phone.
			var win = had && had.closest ? had.closest('[data-window]') : null;
			var sec = win && phoneEl.querySelector('.phone-win[data-win="' + win.getAttribute('data-window') + '"]');
			if (sec && sec.querySelector('.dock-body').hidden) { showPhone(sec.getAttribute('data-win')); }
		} else if (!phone.matches && !api) {
			dropPhone();
			buildDock();
		}
		function refocus() {
			if (!had || had === document.body || !had.isConnected || document.activeElement === had) { return; }
			had.focus();
			if (caret) { try { had.setSelectionRange(caret[0], caret[1]); } catch (e) { /* not a text field */ } }
		}
		refocus();
		setTimeout(refocus, 50);   // the dock places its windows a moment after it is built
		paintFocus();
		paintAlerts();
	}
	function safely(fn) {
		try { fn(); } catch (e) { log('switching view failed: ' + (e && e.message ? e.message : e)); }
	}

	function usePreset(id) {
		if (api) { keepLayout(); }
		prefs.active = id;
		save();
		if (api) { restoring = true; load(id); restoring = false; } else { buildPhone(); }
	}

	// ── Top bar: layout menu ────────────────────────────────────────────────
	var presetSel = $('screen-preset');
	L.PRESETS.forEach(function (p) {
		var o = document.createElement('option');
		o.value = p.id;
		o.textContent = p.label;
		presetSel.appendChild(o);
	});
	presetSel.value = prefs.active;
	presetSel.addEventListener('change', function () { usePreset(presetSel.value); });
	$('screen-reset').addEventListener('click', function () {
		delete prefs.docks[prefs.active];
		save();
		if (api) { restoring = true; build(prefs.active); restoring = false; keepLayout(); } else { buildPhone(); }
	});
	$('screen-add').addEventListener('click', function () { palette.show(); });
	// The shortcut the button shows is the one this keyboard has: Cmd-K on a Mac, Ctrl-K elsewhere (both open it).
	(function () {
		var mac = /Mac|iPhone|iPad/.test(((navigator.userAgentData && navigator.userAgentData.platform) || '') + ' ' + (navigator.platform || ''));
		var kbd = $('screen-add').querySelector('kbd');
		if (kbd) { kbd.textContent = mac ? '⌘K' : 'Ctrl K'; }
		$('screen-add').title = $('screen-add').title.replace('(Ctrl-K)', mac ? '(⌘K)' : '(Ctrl-K)');
	})();

	/** Scroll a box just enough that el is fully inside it (geometry, so it holds in every browser and for a rebuilt list). */
	function keepInView(el, box) {
		if (!el || !box) { return; }
		var r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
		if (r.top < b.top) { box.scrollTop -= b.top - r.top; } else if (r.bottom > b.bottom) { box.scrollTop += r.bottom - b.bottom; }
	}

	/**
	 * Put a fixed-position popup at (x, y) so all of it is on screen: capped at the viewport height (it scrolls inside),
	 * flipped above the point when it does not fit below, shifted left when it would pass the right edge.
	 */
	function placeFloating(el, x, y) {
		var M = 8;
		el.style.maxHeight = (window.innerHeight - 2 * M) + 'px';
		var h = el.offsetHeight, w = el.offsetWidth;
		var top = y;
		if (top + h > window.innerHeight - M) { top = y - h >= M ? y - h : window.innerHeight - M - h; }
		el.style.top = Math.max(M, top) + 'px';
		el.style.left = Math.max(M, Math.min(x, window.innerWidth - M - w)) + 'px';
	}

	// ── The palette (Ctrl-K) and the right-click menu ──────────────────────
	var palette = (function () {
		var box = $('palette'), q = $('palette-q'), list = $('palette-list');
		var items = [], at = 0;
		function entries() {
			var wins = have.map(function (id) {
				return { label: title(id), note: L.whereText(windowInfo(id)), run: function () { addWindow(id); } };
			});
			var lay = L.PRESETS.map(function (p) { return { label: 'Layout: ' + p.label, note: p.id === prefs.active ? 'now' : '', run: function () { presetSel.value = p.id; usePreset(p.id); } }; });
			return wins.concat(lay, [{ label: 'Reset this layout to its preset', note: '', run: function () { $('screen-reset').click(); } }]);
		}
		function paint() {
			var t = q.value.trim().toLowerCase();
			items = entries().filter(function (e) { return !t || e.label.toLowerCase().indexOf(t) >= 0; });
			at = Math.min(at, Math.max(0, items.length - 1));
			list.textContent = '';
			items.forEach(function (e, i) {
				var li = document.createElement('li');
				li.setAttribute('role', 'option');
				li.className = i === at ? 'on' : '';
				li.setAttribute('aria-selected', i === at ? 'true' : 'false');
				li.textContent = e.label;
				if (e.note) { var n = document.createElement('small'); n.textContent = e.note; li.appendChild(n); }
				li.addEventListener('mousedown', function (ev) { ev.preventDefault(); pick(i); });
				list.appendChild(li);
			});
			keepInView(list.querySelector('li.on'), list);
		}
		/** Move the highlight to row n and scroll it into view: the list is not rebuilt, so its scroll position stays. */
		function move(n) {
			at = Math.max(0, Math.min(items.length - 1, n));
			Array.prototype.forEach.call(list.children, function (li, i) {
				li.className = i === at ? 'on' : '';
				li.setAttribute('aria-selected', i === at ? 'true' : 'false');
			});
			keepInView(list.children[at], list);
		}
		function pick(i) { var e = items[i]; hide(); if (e) { e.run(); } }
		function show() { box.hidden = false; q.value = ''; at = 0; paint(); q.focus(); }
		function hide() { box.hidden = true; }
		q.addEventListener('input', function () { at = 0; paint(); });
		q.addEventListener('keydown', function (e) {
			if (e.key === 'ArrowDown') { move(at + 1); e.preventDefault(); }
			else if (e.key === 'ArrowUp') { move(at - 1); e.preventDefault(); }
			else if (e.key === 'PageDown') { move(at + 8); e.preventDefault(); }
			else if (e.key === 'PageUp') { move(at - 8); e.preventDefault(); }
			else if (e.key === 'Home' && (e.ctrlKey || e.metaKey || !q.value)) { move(0); e.preventDefault(); }
			else if (e.key === 'End' && (e.ctrlKey || e.metaKey || !q.value)) { move(items.length - 1); e.preventDefault(); }
			else if (e.key === 'Enter') { pick(at); e.preventDefault(); }
			else if (e.key === 'Escape') { hide(); }
		});
		q.addEventListener('blur', hide);
		document.addEventListener('keydown', function (e) {
			if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); if (box.hidden) { show(); } else { hide(); } }
		});
		return { show: show, hide: hide };
	})();

	(function contextMenu() {
		var menu = $('ctx-menu');
		function hide() { menu.hidden = true; }
		dockEl.addEventListener('contextmenu', function (e) {
			// Over a tab bar's empty part or an empty dock: our menu. Tabs have dockview's; panels keep the browser's.
			if (!e.target.closest('.dv-void-container, .dv-watermark, .dv-tabs-and-actions-container') || e.target.closest('.dv-tab')) { return; }
			e.preventDefault();
			menu.textContent = '';
			var head = document.createElement('div');
			head.className = 'ctx-head';
			head.textContent = 'Open window';
			menu.appendChild(head);
			var group = e.target.closest('.dv-groupview');
			var near = null;
			if (group && api) {
				api.groups.forEach(function (g) { if (g.element === group && g.activePanel) { near = g.activePanel.id; } });
			}
			have.filter(function (id) { return !api.getPanel(id); }).forEach(function (id) {
				var b = document.createElement('button');
				b.type = 'button';
				b.setAttribute('role', 'menuitem');
				b.textContent = title(id);
				b.addEventListener('click', function () { hide(); addWindow(id, near); });
				menu.appendChild(b);
			});
			if (menu.childElementCount === 1) { menu.appendChild(Object.assign(document.createElement('p'), { className: 'muted small', textContent: 'Every window is open.' })); }
			menu.hidden = false;
			placeFloating(menu, e.clientX, e.clientY);
			var first = menu.querySelector('button');
			if (first) { first.focus(); }
		});
		// Arrow keys, Home/End and PageUp/PageDown move the focus; the focused item scrolls into view.
		menu.addEventListener('keydown', function (e) {
			var items = Array.prototype.slice.call(menu.querySelectorAll('button'));
			var at = items.indexOf(document.activeElement);
			var page = Math.max(1, Math.floor(menu.clientHeight / ((items[0] && items[0].offsetHeight) || 28)) - 1);
			var to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1, PageDown: at + page, PageUp: at - page }[e.key];
			if (to === undefined || !items.length) { return; }
			e.preventDefault();
			var target = items[Math.max(0, Math.min(items.length - 1, to))];
			target.focus();
			keepInView(target, menu);
		});
		document.addEventListener('click', function (e) { if (!menu.contains(e.target)) { hide(); } });
		document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !menu.hidden) { hide(); } });
	})();

	// ── Focus car and comparison set ────────────────────────────────────────
	var carSel = $('focus-car'), setSel = $('focus-set'), listIn = $('focus-list');
	var focusKey = 'rw-screen-focus-' + boot.planId;
	// This tab's own choice (kept over a reload) wins over the person's saved one.
	var tabFocus = (function () { try { return JSON.parse(sessionStorage.getItem(focusKey) || 'null'); } catch (e) { return null; } })();
	var focus = tabFocus ? F.clean(tabFocus) : F.fromPref(prefs.focus, boot.planId);

	function session() { var f = window.RWField && window.RWField.read ? window.RWField.read() : null; return f ? f.session : null; }

	function paintFocus() {
		setSel.value = focus.set;
		listIn.hidden = focus.set !== 'list';
		if (document.activeElement !== listIn) { listIn.value = focus.list.join(', '); }
		var s = session();
		var cars = s && typeof s.order === 'function' ? s.order() : [];
		var want = [''].concat(cars.map(function (c) { return String(c.number); }));
		if (focus.car && want.indexOf(focus.car) < 0) { want.push(focus.car); }
		var have2 = Array.prototype.map.call(carSel.options, function (o) { return o.value; });
		if (want.join('|') !== have2.join('|')) {
			carSel.textContent = '';
			want.forEach(function (n) {
				var o = document.createElement('option');
				o.value = n;
				var c = n && s ? s.byNumber(n) : null;
				o.textContent = !n ? 'Our car' + (ourCar ? ' #' + ourCar : '') : '#' + n + (c && s.classes[c.classId] ? ' · ' + s.classes[c.classId] : '') + (c && c.name ? ' · ' + c.name : '');
				carSel.appendChild(o);
			});
		}
		carSel.value = focus.car;
	}
	function setFocus(f) {
		focus = F.clean(f);
		try { sessionStorage.setItem(focusKey, JSON.stringify(focus)); } catch (e) { /* private mode: the tab keeps it */ }
		prefs.focus = F.toPref(focus, boot.planId, prefs.focus);
		save();
		hub.publish('focus', focus);
	}
	carSel.addEventListener('change', function () { setFocus(Object.assign({}, focus, { car: carSel.value })); });
	setSel.addEventListener('change', function () { setFocus(Object.assign({}, focus, { set: setSel.value })); if (setSel.value === 'list') { listIn.focus(); } });
	listIn.addEventListener('change', function () { setFocus(Object.assign({}, focus, { list: listIn.value })); });
	hub.on('focus', function (f) { focus = F.clean(f); paintFocus(); decorate(); });
	if (!hub.get('focus')) { hub.publish('focus', focus); }

	/**
	 * The Field and Rivals windows mark the focus car and its comparison set
	 * (their own scripts draw the tables; the marks go on after each draw).
	 */
	function decorate() {
		var s = session();
		var car = F.carOf(focus, ourCar);
		var set = F.compare(s, focus, ourCar);
		[['ft-rows', 1], ['strategy-rivals', 1]].forEach(function (t) {
			var host = W.byId(t[0]);
			if (!host) { return; }
			Array.prototype.forEach.call(host.querySelectorAll('tr'), function (tr) {
				var td = tr.children[t[1]];
				if (!td || td.tagName !== 'TD') { return; }
				var m = /#([A-Za-z0-9]+)/.exec(td.textContent);
				var n = m ? m[1] : null;
				tr.classList.toggle('fc-focus', !!n && n === car);
				tr.classList.toggle('fc-compare', !!n && set.indexOf(n) >= 0);
				tr.classList.toggle('fc-other', !!n && n !== car && set.indexOf(n) < 0 && focus.set !== 'field');
			});
		});
	}
	var decorQueued = false;
	function decorateSoon() {
		if (decorQueued) { return; }
		decorQueued = true;
		setTimeout(function () { decorQueued = false; paintFocus(); decorate(); }, 0);
	}
	document.addEventListener('rw:field', decorateSoon);
	// Rivals redraw on their own clock (every few seconds): keep their marks.
	setInterval(decorate, 2000);

	// ── The alert strip ─────────────────────────────────────────────────────
	var strip = $('alert-strip');
	var rcSummary = [];
	var alertSig = null;
	document.addEventListener('rw:race-control', function (e) { rcSummary = (e.detail && e.detail.summary) || []; paintAlerts(); });
	function paintAlerts() {
		if (!A || !strip) { return; }
		var v = hub.get('sheet') || {};
		var list = A.alerts({
			mode: mode, raceOver: v.raceOver, official: v.official, telemetry: v.telemetry, nowMs: Date.now() + (v.clockOffset || 0),
			conn: hub.get('conn'), layoutSave: layoutSave, readout: v.readout,
			pit: v.readout && S ? S.pitIn(v.readout) : null, chips: hub.get('chips') || v.chips, raceControl: rcSummary,
			car: ourCar, ours: ftBoot ? ftBoot.ours : []
		});
		var sig = JSON.stringify(list) + prefs.compact;
		if (sig === alertSig) { return; }
		alertSig = sig;
		A.draw(strip, list, prefs.compact, function (compact) { prefs.compact = compact; save(); alertSig = null; paintAlerts(); });
	}
	hub.on('sheet', paintAlerts);
	hub.on('conn', paintAlerts);
	hub.on('chips', paintAlerts);
	document.addEventListener('rw:timing', function () { setTimeout(paintAlerts, 0); });
	setInterval(paintAlerts, 1000);

	// ── Start ─────────────────────────────────────────────────────────────
	applyCards();
	if (phone.matches || !DV) { buildPhone(); } else { buildDock(); }
	if (phone.addEventListener && DV) {
		phone.addEventListener('change', function () { safely(switchView); });
	}
	paintFocus();
	paintAlerts();
})();
