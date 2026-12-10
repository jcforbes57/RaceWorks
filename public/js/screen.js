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
		paintDirty();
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
		var order = L.phoneOrder(baseId(prefs.active), have, entryIds);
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
	/** The "?" at the top of an open phone window, when the window has an explanation. */
	function phoneHelp(id, body) {
		if (!window.RWHelp || body.querySelector(':scope > .rw-help-btn') || !window.RWHelp.has(id)) { return; }
		var b = window.RWHelp.button(id);
		b.classList.add('phone-help');
		body.insertBefore(b, body.firstChild);
	}
	function showPhone(id) {
		Array.prototype.forEach.call(phoneEl.querySelectorAll('.phone-win'), function (sec) {
			var win = sec.getAttribute('data-win');
			var body = sec.querySelector('.dock-body');
			var on = win === id && body.hidden;
			if (!on && !body.hidden) { close(win); body.hidden = true; }
			if (on) { body.hidden = false; open(win, body); phoneHelp(win, body); }
			sec.querySelector('.phone-head').setAttribute('aria-expanded', on ? 'true' : 'false');
			sec.classList.toggle('open', on);
		});
	}

	// ── The dock ────────────────────────────────────────────────────────────

	function popoutOptions() {
		return {
			popoutUrl: dockEl.getAttribute('data-popout') || undefined,
			onDidOpen: function (e) { W.addDocument(e.window.document); if (window.RWScrollKeep) { window.RWScrollKeep.attach(e.window.document); } },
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
		// "?" opens the explanation of the window whose tab is showing (public/js/rw-help.js); hidden when that window has none.
		var helpBtn = btn('?', 'What this window shows', function () { /* RWHelp.attach opens it */ });
		helpBtn.classList.add('dock-act-help');
		helpBtn.hidden = true;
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
		// The lap list's column chips sit in its tab bar, before the buttons.
		var chips = null;
		function showHelp() {
			var H = window.RWHelp;
			var a = params && params.group.activePanel;
			if (!H || !a) { return; }
			var had = helpBtn.getAttribute('data-help-btn');
			if (had !== a.id) { H.attach(helpBtn, a.id); }
			helpBtn.hidden = !H.has(a.id, params.group.element.ownerDocument);
			if (had !== a.id || helpBtn.hidden) { H.refresh(helpBtn); }
		}
		function showCards() {
			showHelp();
			var a = params && params.group.activePanel;
			cardsBtn.hidden = !(a && a.id === 'boxes' && cardsAvailable());
			var want = !!(a && a.id === LAPS && columnsAvailable());
			if (want && !chips) { chips = window.RWLayout.columnChips(); chips.classList.add('dock-chips'); el.insertBefore(chips, el.firstChild); }
			if (chips) { chips.hidden = !want; }
			fitChips();
		}
		// The group chips give way to one "Columns" chip when the tab bar cannot hold the tabs and the chips together.
		var fullWidth = 360;   // the group chips' width, measured whenever they are showing
		function fitChips() {
			if (!chips || chips.hidden || !params) { return; }
			var g = params.group;
			var width = g.element.clientWidth;
			if (!width) { return; }
			if (!chips.isCompact()) { fullWidth = chips.offsetWidth || fullWidth; }
			// The tabs and the buttons as they are drawn (the guesses are for a tab bar not laid out yet): a pop-out with
			// many tabs is not judged by a fixed width per tab.
			var tabEls = g.element.querySelectorAll('.dv-tab');
			var drawn = 0;
			Array.prototype.forEach.call(tabEls, function (t) { drawn += t.offsetWidth; });
			var tabs = drawn || g.panels.length * 112;
			var buttons = 24;   // the tab bar's padding
			Array.prototype.forEach.call(el.children, function (c) { if (c !== chips) { buttons += c.offsetWidth || 0; } });
			if (buttons < 60) { buttons = 150; }
			chips.setCompact(width < tabs + buttons + fullWidth);
		}
		return {
			element: el,
			init: function (p) {
				params = p;
				subs.push(p.group.api.onDidActivePanelChange(showCards), p.containerApi.onDidLayoutChange(showCards));
				if (window.ResizeObserver) { var ro = new ResizeObserver(function () { fitChips(); }); ro.observe(p.group.element); subs.push({ dispose: function () { ro.disconnect(); } }); }
				// A pop-out's size changes are not seen by this window's observer: look again now and then.
				var seenWin = null;
				var onResize = function () { fitChips(); };
				function watchWindow() {
					var w = p.group.element.ownerDocument.defaultView;
					if (!w || w === seenWin) { return; }
					if (seenWin) { try { seenWin.removeEventListener('resize', onResize); } catch (e) { /* window closed */ } }
					seenWin = w;
					w.addEventListener('resize', onResize);
				}
				subs.push({ dispose: function () { if (seenWin) { try { seenWin.removeEventListener('resize', onResize); } catch (e) { /* window closed */ } } } });
				watchWindow();
				subs.push(p.containerApi.onDidLayoutChange(watchWindow));
				var tick = setInterval(function () { fitChips(); showHelp(); }, 700); subs.push({ dispose: function () { clearInterval(tick); } });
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

	// ── Dragging a window: where it came from, where it will go, new row and column zones ──
	var drag = window.RWScreenDrag.attach({ getApi: function () { return api; }, dockEl: dockEl, log: log, flash: flash, onSplit: sizeSplit });
	/**
	 * A window dropped into a split of its own is given its natural size (short strips like the Timeline are not made
	 * half the dock). Only at the drop: after that the borders are the person's.
	 */
	function sizeSplit(group, dir, ref) {
		if (!api || !group || group.api.location.type !== 'grid') { return; }
		var ids = group.panels.map(function (p) { return p.id; });
		if (ids.indexOf('boxes') >= 0) { userSized = false; setSized(prefs.active, false); watchFit(); return; }
		var size = L.landing(ids, dir, { width: dockEl.clientWidth, height: dockEl.clientHeight });
		if (size) {
			if (size.height) { drag.settle(group, ref, size); } else { group.api.setSize(size); }
		}
	}
	var dropDirs = { top: 'above', bottom: 'below', left: 'left', right: 'right' };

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
	var LAPS = 'laps';   // the window whose columns the chips and the header menu change
	function columnsAvailable() { return mode === 'race' && !!window.RWLayout && !!window.RWLayout.columnChips && have.indexOf(LAPS) >= 0; }
	/** The lap table's hidden columns are this person's own on this screen: saved in the screen prefs, per window. */
	function applyColumns() {
		if (!columnsAvailable()) { return; }
		var hidden = prefs.columns && prefs.columns[LAPS] ? prefs.columns[LAPS] : null;
		window.RWLayout.useColumns(hidden, function (list) {
			var all = Object.assign({}, prefs.columns);
			if (list.length) { all[LAPS] = list; } else { delete all[LAPS]; }
			if (Object.keys(all).length) { prefs.columns = all; } else { delete prefs.columns; }
			save();
		});
	}
	function applyCards() {
		if (!cardsAvailable() || !prefs.cards) { return; }
		// Cards added since the list was saved join it, after the card they follow, once.
		var upd = window.RWLayout.withNewCards(prefs.cards, prefs.cardsSeen);
		if (upd.cards.join() !== prefs.cards.join() || !prefs.cardsSeen) {
			prefs.cards = upd.cards;
			prefs.cardsSeen = upd.seen;
			save();
		}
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
		// The window's other visible parts (the live-fuel note under the cards) are part of what has to fit.
		var parts = 0;
		Array.prototype.forEach.call(body ? body.querySelectorAll('[data-window-part="boxes"]') : [], function (n) {
			if (n.hidden) { return; }
			var ps = window.getComputedStyle(n);
			parts += n.offsetHeight + (parseFloat(ps.marginTop) || 0) + (parseFloat(ps.marginBottom) || 0);
		});
		// The cards' full height: in a window that is too short for them they scroll, and offsetHeight is only what shows.
		var want = L.fitHeight(root.scrollHeight + parts, chrome, dockEl.clientHeight * 0.6);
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
			var note = $('live-fuel-note');
			if (note) { fitWatch.observe(note); }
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
			prefs.cardsSeen = list.map(function (c) { return c.key; });
			RL.useCards(prefs.cards);
			save();
			if (!userSized) { watchFit(); }
		}));
		var row = document.createElement('div');
		row.className = 'cards-pop-foot';
		[['Default', function () {
			delete prefs.cards;
			delete prefs.cardsSeen;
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

	function build(layoutId) {
		var presetId = baseId(layoutId);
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
		if ((prefs.sized || []).indexOf(layoutId) >= 0) { setSized(layoutId, false); save(); }
		if (steps.some(function (s) { return L.fitsContent(s.id); })) { watchFit(); }
	}

	function load(presetId) {
		var dock = prefs.docks[presetId] || (savedEntry(presetId) || {}).dock;
		var wins = dock ? L.dockWindows(dock) : [];
		if (dock && wins.length && wins.every(function (id) { return have.indexOf(id) >= 0; })) {
			try {
				api.fromJSON(L.restorable(dock));
				api.panels.forEach(function (p) { var t = title(p.id); if (t && p.title !== t) { p.api.setTitle(t); } });
				// A Summary still at the height the preset gave it has not been sized by hand: it takes its cards' height.
				userSized = (prefs.sized || []).indexOf(presetId) >= 0;
				// Unless sized by hand (prefs.sized: kept, and it scrolls), the Summary follows its cards' height.
				var bp = api.getPanel('boxes');
				if (!userSized && bp && bp.group.api.location.type === 'grid') { watchFit(); }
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
		// An arrangement kept for the first time is in step with the preset as it is now.
		if (L.preset(prefs.active) && !(prefs.built || {})[prefs.active]) { prefs.built = L.stamped(prefs.built, prefs.active); }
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
		fillLayouts();
		api.onDidLayoutChange(function () { keepLayout(); redrawSized(); });
		// A drop on a group's edge makes a split too (dockview's own zones): size what landed in it.
		api.onDidDrop(function (e) {
			var dir = dropDirs[e.position];
			var data = e.getData && e.getData();
			var panel = data && data.panelId ? api.getPanel(data.panelId) : null;
			if (dir && panel) { setTimeout(function () { sizeSplit(panel.group, dir, e.group); }, 0); }
		});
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
		// A saved layout brings its cards, columns and Summary height along.
		var kept = savedEntry(id);
		if (kept && !prefs.docks[id]) { takeArrangement(kept, id); }
		save();
		if (api) { restoring = true; load(id); restoring = false; applyCards(); applyColumns(); } else { buildPhone(); }
		fillLayouts();
	}

	// ── Top bar: layout menu ────────────────────────────────────────────────
	var presetSel = $('screen-preset');
	var dirtyEl = $('screen-dirty');
	function baseId(id) { return L.baseOf(prefs.layouts, id); }
	function layoutName(id) { var c = L.choices(prefs.layouts).filter(function (x) { return x.id === id; })[0]; return c ? c.label : id; }
	/** What was saved for a layout: the person's own entry, or their own version of a built-in; undefined when nothing was. */
	function savedEntry(id) {
		var own = (prefs.layouts || []).filter(function (l) { return l.id === id; })[0];
		return own || (prefs.mine || {})[id];
	}
	/** The arrangement now: the dock, and the cards, hidden columns and Summary height that go with it. */
	function arrangement() {
		var out = { dock: api.toJSON() };
		if (prefs.cards) { out.cards = prefs.cards.slice(); }
		if (prefs.columns) { out.columns = JSON.parse(JSON.stringify(prefs.columns)); }
		if ((prefs.sized || []).indexOf(prefs.active) >= 0) { out.summarySized = true; }
		return out;
	}
	/** Make a saved arrangement's cards, columns and Summary height the live ones (its dock is loaded by load()). */
	function takeArrangement(e, id) {
		if (e.cards) { prefs.cards = e.cards.slice(); } else { delete prefs.cards; delete prefs.cardsSeen; }
		if (e.columns) { prefs.columns = JSON.parse(JSON.stringify(e.columns)); } else { delete prefs.columns; }
		setSized(id, !!e.summarySized);
	}
	/** Is the live arrangement different from the selected layout's saved one? Nothing saved: nothing to differ from. */
	function isModified() {
		var e = savedEntry(prefs.active);
		if (!e || !api) { return false; }
		var now = arrangement();
		return !L.sameLayout(now.dock, e.dock) || JSON.stringify(now.cards || null) !== JSON.stringify(e.cards || null)
			|| JSON.stringify(now.columns || null) !== JSON.stringify(e.columns || null);
	}
	var dirtyTimer = null;
	function paintDirty() {
		clearTimeout(dirtyTimer);
		dirtyTimer = setTimeout(function () { if (dirtyEl) { dirtyEl.hidden = !isModified(); } }, 300);
	}

	/** A built-in preset's definition changed since this person kept their arrangement of it: a line by the Layout list says so. */
	var noteEl = $('screen-note');
	function paintPresetNote() {
		if (!noteEl) { return; }
		var id = prefs.active;
		var up = L.preset(id) ? L.updatedPreset(prefs, id, !!(prefs.docks[id] || (prefs.mine || {})[id])) : null;
		noteEl.hidden = !up;
		var rb = $('screen-reset');
		if (rb) { rb.classList.toggle('reset-due', !!up); }
		if (up) { $('screen-note-text').textContent = up.label + ' was updated \u00b7 press Reset to see it'; }
	}
	if (noteEl) {
		$('screen-note-x').addEventListener('click', function () {
			if (L.preset(prefs.active)) { prefs.built = L.stamped(prefs.built, prefs.active); save(); }
			paintPresetNote();
		});
	}

	/** The Layout list: the built-in presets, then the person's own, then what can be done with them. */
	function fillLayouts() {
		paintPresetNote();
		if (!presetSel) { return; }
		presetSel.textContent = '';
		var add = function (parent, value, text) { var o = document.createElement('option'); o.value = value; o.textContent = text; parent.appendChild(o); return o; };
		var ch = L.choices(prefs.layouts);
		ch.filter(function (c) { return !c.own; }).forEach(function (c) { add(presetSel, c.id, c.label + ((prefs.mine || {})[c.id] ? ' (mine)' : '')); });
		var mine = ch.filter(function (c) { return c.own; });
		if (mine.length) {
			var og = document.createElement('optgroup');
			og.label = 'My layouts';
			mine.forEach(function (c) { add(og, c.id, c.label); });
			presetSel.appendChild(og);
		}
		if (api) {
			var acts = document.createElement('optgroup');
			acts.label = 'Layout';
			add(acts, '@saveas', 'Save layout as…');
			add(acts, '@save', prefs.layouts && savedEntry(prefs.active) && !(prefs.mine || {})[prefs.active] ? 'Save' : 'Save as my ' + layoutName(prefs.active));
			if (mine.length) { add(acts, '@manage', 'Manage layouts…'); }
			presetSel.appendChild(acts);
		}
		presetSel.value = prefs.active;
		paintDirty();
	}
	function saveLayoutAs() {
		if ((prefs.layouts || []).length >= L.MAX_LAYOUTS) { window.alert('You can keep ' + L.MAX_LAYOUTS + ' layouts. Delete one in Manage layouts first.'); return; }
		var name = window.prompt('Name for this layout (it keeps the windows, sizes, cards and columns as they are now):', '');
		if (name === null) { return; }
		var why = L.nameProblem(name, prefs.layouts, null);
		if (why) { window.alert(why); return; }
		keepLayout();
		var id = L.nextLayoutId(prefs.layouts);
		var entry = Object.assign({ id: id, name: L.cleanName(name), base: baseId(prefs.active) }, arrangement());
		if (entry.summarySized) { setSized(id, true); }
		prefs.layouts = (prefs.layouts || []).concat([entry]);
		prefs.active = id;
		prefs.docks[id] = entry.dock;
		save();
		fillLayouts();
	}
	function saveLayout() {
		var id = prefs.active, own = (prefs.layouts || []).filter(function (l) { return l.id === id; })[0];
		if (!window.confirm(own ? 'Replace "' + own.name + '" with the arrangement now?' : 'Keep the arrangement now as your own ' + layoutName(id) + '? Reset brings back the built-in one.')) { return; }
		keepLayout();
		var arr = arrangement();
		if (own) { Object.assign(own, arr); if (!arr.summarySized) { delete own.summarySized; } if (!arr.cards) { delete own.cards; } if (!arr.columns) { delete own.columns; } } else { prefs.mine = Object.assign({}, prefs.mine, (function () { var o = {}; o[id] = arr; return o; })()); }
		save();
		fillLayouts();
	}
	function resetLayout() {
		var id = prefs.active, own = (prefs.layouts || []).filter(function (l) { return l.id === id; })[0];
		if (!own && (prefs.mine || {})[id]) {
			if (!window.confirm('Go back to the built-in ' + layoutName(id) + '? Your saved version of it is dropped.')) { return; }
			delete prefs.mine[id];
			if (!Object.keys(prefs.mine).length) { delete prefs.mine; }
		}
		delete prefs.docks[id];
		if (own) { takeArrangement(own, id); } else if (L.preset(id)) { prefs.built = L.stamped(prefs.built, id); }
		save();
		if (api) {
			restoring = true;
			if (own) { load(id); } else { build(id); }
			restoring = false;
			keepLayout();
			applyCards();
			applyColumns();
		} else { buildPhone(); }
		fillLayouts();
	}
	var layoutsPop = null;
	function closeManage() { if (layoutsPop) { layoutsPop.remove(); layoutsPop = null; } }
	function manageLayouts() {
		closeManage();
		var pop = document.createElement('div');
		pop.className = 'layouts-pop';
		pop.setAttribute('role', 'dialog');
		pop.setAttribute('aria-label', 'Manage layouts');
		var h = document.createElement('h3');
		h.textContent = 'My layouts';
		pop.appendChild(h);
		(prefs.layouts || []).forEach(function (l) {
			var row = document.createElement('div');
			row.className = 'layouts-row';
			row.setAttribute('data-layout', l.id);
			var nm = document.createElement('span');
			nm.className = 'layouts-name';
			nm.textContent = l.name;
			row.appendChild(nm);
			[['Rename', function () {
				var to = window.prompt('New name:', l.name);
				if (to === null) { return; }
				var why = L.nameProblem(to, prefs.layouts, l.id);
				if (why) { window.alert(why); return; }
				l.name = L.cleanName(to);
				save();
				fillLayouts();
				manageLayouts();
			}], ['Delete', function () {
				if (!window.confirm('Delete the layout "' + l.name + '"?')) { return; }
				prefs.layouts = prefs.layouts.filter(function (x) { return x.id !== l.id; });
				if (!prefs.layouts.length) { delete prefs.layouts; }
				delete prefs.docks[l.id];
				setSized(l.id, false);
				if (prefs.active === l.id) { usePreset(l.base); } else { save(); fillLayouts(); }
				manageLayouts();
			}]].forEach(function (b) {
				var btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'btn btn-s';
				btn.textContent = b[0];
				btn.addEventListener('click', b[1]);
				row.appendChild(btn);
			});
			pop.appendChild(row);
		});
		if (!(prefs.layouts || []).length) {
			var none = document.createElement('p');
			none.className = 'empty';
			none.textContent = 'No layouts of your own yet. Choose "Save layout as…" in the Layout list.';
			pop.appendChild(none);
		}
		var done = document.createElement('button');
		done.type = 'button';
		done.className = 'btn btn-s';
		done.textContent = 'Done';
		done.addEventListener('click', closeManage);
		pop.appendChild(done);
		document.body.appendChild(pop);
		layoutsPop = pop;
	}
	fillLayouts();
	presetSel.addEventListener('change', function () {
		var v = presetSel.value;
		if (v.charAt(0) !== '@') { usePreset(v); return; }
		presetSel.value = prefs.active;
		if (v === '@saveas') { saveLayoutAs(); } else if (v === '@save') { saveLayout(); } else if (v === '@manage') { manageLayouts(); }
	});
	$('screen-reset').addEventListener('click', resetLayout);
	$('screen-add').addEventListener('click', function () { palette.show(); });
	// The shortcut the button shows is the one this keyboard has: Cmd-K on a Mac, Ctrl-K elsewhere (both open it).
	(function () {
		var mac = /Mac|iPhone|iPad/.test(((navigator.userAgentData && navigator.userAgentData.platform) || '') + ' ' + (navigator.platform || ''));
		var kbd = $('screen-add').querySelector('kbd');
		if (kbd) { kbd.textContent = mac ? '⌘K' : 'Ctrl K'; }
		$('screen-add').title = $('screen-add').title.replace('(Ctrl-K)', mac ? '(⌘K)' : '(Ctrl-K)');
	})();

	var keepInView = window.RWMenu.keepInView, placeFloating = window.RWMenu.place;

	// ── The palette (Ctrl-K) and the right-click menu ──────────────────────
	var palette = (function () {
		var box = $('palette'), q = $('palette-q'), list = $('palette-list');
		var items = [], at = 0;
		function entries() {
			var wins = have.map(function (id) {
				return { label: title(id), note: L.whereText(windowInfo(id)), run: function () { addWindow(id); } };
			});
			var lay = L.choices(prefs.layouts).map(function (p) { return { label: 'Layout: ' + p.label, note: p.id === prefs.active ? 'now' : '', run: function () { presetSel.value = p.id; usePreset(p.id); } }; });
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
		dockEl.addEventListener('contextmenu', function (e) {
			// Over a tab bar's empty part or an empty dock: our menu. Tabs have dockview's; panels keep the browser's.
			if (!e.target.closest('.dv-void-container, .dv-watermark, .dv-tabs-and-actions-container') || e.target.closest('.dv-tab')) { return; }
			e.preventDefault();
			var group = e.target.closest('.dv-groupview');
			var near = null;
			if (group && api) {
				api.groups.forEach(function (g) { if (g.element === group && g.activePanel) { near = g.activePanel.id; } });
			}
			window.RWMenu.open({
				el: $('ctx-menu'), x: e.clientX, y: e.clientY,
				entries: function () {
					var rows = [{ head: 'Open window' }];
					have.filter(function (id) { return !api.getPanel(id); }).forEach(function (id) {
						rows.push({ label: title(id), run: function () { addWindow(id, near); } });
					});
					if (rows.length === 1) { rows.push({ note: 'Every window is open.' }); }
					return rows;
				}
			});
		});
	})();

	// ── Extra picks: the Driver report's and Stints' added drivers and cars, this person's per event ──
	(function () {
		var XP = window.RWExtraPicks;
		if (!XP || !boot.eventId) { return; }
		var now = XP.read(prefs.picks, boot.eventId);
		hub.on('picks', function (p) {
			var next = XP.read({ e: p }, 'e');
			if (JSON.stringify(next) === JSON.stringify(now)) { return; }
			now = next;
			prefs.picks = XP.write(prefs.picks, boot.eventId, next);
			if (!Object.keys(prefs.picks).length) { delete prefs.picks; }
			save();
		});
		hub.publish('picks', now);
	})();

	// ── Focus car and comparison set ────────────────────────────────────────
	var carSel = $('focus-car'), setSel = $('focus-set'), listIn = $('focus-list');
	var focusKey = 'rw-screen-focus-' + boot.planId;
	// This tab's own choice (kept over a reload) wins over the person's saved one.
	var tabFocus = (function () { try { return JSON.parse(sessionStorage.getItem(focusKey) || 'null'); } catch (e) { return null; } })();
	var focus = tabFocus ? F.clean(tabFocus) : F.fromPref(prefs.focus, boot.planId);

	function session() { var f = window.RWField && window.RWField.read ? window.RWField.read() : null; return f ? f.session : null; }

	// ── Each window's own vs ──
	var WV = window.RWWindowVs;
	/** The windows following the header's vs, in the select's tooltip. */
	function paintVsTitle() {
		var base = 'Which cars the focus car is compared with';
		if (!WV) { setSel.title = base; return; }
		var open = Object.keys(WV.USERS).filter(function (id) { return W.isMounted(id); });
		var names = WV.followers(hub, open);
		setSel.title = base + '.\n' + (names.length ? 'Following this: ' + names.join(', ') + '.' : 'No open window follows it.') + '\nEach window has its own vs choice too.';
	}
	if (WV) {
		hub.publish('vs', prefs.vs || {});
		hub.on('vs-pick', function (p) {
			if (!p || !p.id || !p.n) { return; }
			var next = Object.assign({}, prefs.vs);
			var set = F.cleanOverride(p.set);
			if (set) { next[p.id] = set; } else { delete next[p.id]; }
			if (Object.keys(next).length) { prefs.vs = next; } else { delete prefs.vs; }
			save();
			hub.publish('vs', prefs.vs || {});
			paintVsTitle();
		});
		hub.on('vs', function () { setTimeout(function () { paintVsTitle(); decorate(); }, 0); });
	}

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
	// A link in a window ({window: id}) opens that window, or brings it up if it is closed or collapsed.
	hub.on('goto', function (t) { if (t && typeof t.window === 'string' && have.indexOf(t.window) >= 0) { reveal(t.window); } });
	hub.on('focus', function (f) { focus = F.clean(f); paintFocus(); decorate(); });
	if (!hub.get('focus')) { hub.publish('focus', focus); }

	/**
	 * The Field and Rivals windows mark the focus car and its comparison set
	 * (their own scripts draw the tables; the marks go on after each draw).
	 */
	function decorate() {
		var s = session();
		var car = F.carOf(focus, ourCar);
		[['ft-rows', 1, ''], ['strategy-rivals', 1, 'rivals']].forEach(function (t) {
			var host = W.byId(t[0]);
			if (!host) { return; }
			// Rivals has its own vs choice; Field follows the header's.
			var set = t[2] && WV ? WV.resolve(hub, t[2], s, car) : F.compare(s, focus, ourCar);
			var setName = t[2] ? F.effectiveSet(focus, WV && WV.override(hub, t[2])) : focus.set;
			Array.prototype.forEach.call(host.querySelectorAll('tr'), function (tr) {
				var td = tr.children[t[1]];
				if (!td || td.tagName !== 'TD') { return; }
				var m = /#([A-Za-z0-9]+)/.exec(td.textContent);
				var n = m ? m[1] : null;
				tr.classList.toggle('fc-focus', !!n && n === car);
				tr.classList.toggle('fc-compare', !!n && set.indexOf(n) >= 0);
				tr.classList.toggle('fc-other', !!n && n !== car && set.indexOf(n) < 0 && setName !== 'field');
			});
			if (t[2]) { vsFirst(host); }
		});
		if (WV) { rivalsVsBar(); }
	}

	/** Rivals: the focus car's row, then the vs set's cars, then the rest, each group in the table's own order. */
	function vsFirst(host) {
		var body = host.querySelector('tbody');
		if (!body) { return; }
		var rows = Array.prototype.slice.call(body.children);
		var rank = function (tr) { return tr.classList.contains('fc-focus') || tr.classList.contains('ft-us-row') ? 0 : tr.classList.contains('fc-compare') ? 1 : 2; };
		var want = rows.map(function (tr, i) { return { tr: tr, i: i }; }).sort(function (a, b) { return rank(a.tr) - rank(b.tr) || a.i - b.i; }).map(function (x) { return x.tr; });
		if (want.every(function (tr, i) { return tr === rows[i]; })) { return; }
		want.forEach(function (tr) { body.appendChild(tr); });
	}

	/** The Rivals window's vs select, in a bar above the table (the table's own draw leaves it alone). */
	function rivalsVsBar() {
		var host = W.byId('strategy-rivals');
		if (!host || !host.parentNode) { return; }
		var top = host.previousElementSibling;
		if (!top || !top.classList.contains('cw-rivals-vs')) {
			top = host.ownerDocument.createElement('div');
			top.className = 'cw-top cw-rivals-vs';
			host.parentNode.insertBefore(top, host);
		}
		WV.bar(top, hub, 'rivals', window.RWKeepView);
	}
	var decorQueued = false;
	function decorateSoon() {
		if (decorQueued) { return; }
		decorQueued = true;
		setTimeout(function () { decorQueued = false; paintFocus(); decorate(); }, 0);
	}
	document.addEventListener('rw:field', decorateSoon);
	// A table redrawn without its marks would paint once undimmed before the next pass:
	// mark the rows in the same task as the draw, which is before the browser paints.
	['ft-rows', 'strategy-rivals'].forEach(function (id) {
		var host = W.byId(id);
		if (host && window.MutationObserver) { new MutationObserver(decorate).observe(host, { childList: true, subtree: true }); }
	});
	setInterval(function () { decorate(); if (WV) { paintVsTitle(); } }, 2000);

	// ── The alert strip ─────────────────────────────────────────────────────
	var strip = $('alert-strip');
	var rcSummary = [];
	var alertSig = null;
	document.addEventListener('rw:race-control', function (e) { rcSummary = (e.detail && e.detail.summary) || []; paintAlerts(); });
	/** The feed lights the sheet draws (strategy.js colours them): { telemetry: { state, on, ready }, … }. */
	function feedLights() {
		var out = {};
		['telemetry', 'timing', 'stream'].forEach(function (k) {
			var el = $('light-' + k);
			if (el) { out[k] = { state: el.getAttribute('data-state'), on: el.getAttribute('data-on') === '1', ready: !el.hasAttribute('data-unset') }; }
		});
		return out;
	}
	/** The whole strip's tint and pulse follow the flag (A.stripState); the green flash after a caution lasts A.FLASH_MS. */
	var stripPrev = null, stripClass = '';
	function paintStripState(list) {
		stripPrev = A.stripState(list, stripPrev, Date.now());
		var cls = 'strip-' + stripPrev.state;
		if (cls !== stripClass) {
			if (stripClass) { strip.classList.remove(stripClass); }
			strip.classList.add(cls);
			stripClass = cls;
		}
	}
	// The comparison set's events (A.vsAlerts): what was already raised is kept in this browser per sheet, so a reload raises nothing twice.
	var vsStateKey = 'rw-vs-alerts-' + boot.planId;
	var vsState = (function () { try { return JSON.parse(localStorage.getItem(vsStateKey) || 'null'); } catch (e) { return null; } })();
	function vsEvents(nowMs) {
		if (!window.RWVsWatch || mode !== 'race') { return []; }
		var cars;
		try { cars = window.RWVsWatch(); } catch (e) { return []; }
		var r = A.vsAlerts({ cars: cars, nowMs: nowMs }, vsState);
		var changed = JSON.stringify(r.state) !== JSON.stringify(vsState);
		vsState = r.state;
		if (changed) { try { localStorage.setItem(vsStateKey, JSON.stringify(vsState)); } catch (e) { /* private mode: kept for this page only */ } }
		return r.alerts;
	}
	function paintAlerts() {
		if (!A || !strip) { return; }
		var v = hub.get('sheet') || {};
		var list = A.alerts({
			mode: mode, raceOver: v.raceOver, official: v.official, telemetry: v.telemetry, nowMs: Date.now() + (v.clockOffset || 0),
			conn: hub.get('conn'), layoutSave: layoutSave, readout: v.readout,
			pit: v.readout && S ? S.pitIn(v.readout) : null, chips: hub.get('chips') || v.chips, raceControl: rcSummary,
			car: ourCar, ours: ftBoot ? ftBoot.ours : [],
			vs: v.raceOver ? [] : vsEvents(Date.now()),
			lights: feedLights(), weather: !!$('strat-weather')
		});
		paintStripState(list);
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
	applyColumns();
	if (phone.matches || !DV) { buildPhone(); } else { buildDock(); }
	if (phone.addEventListener && DV) {
		phone.addEventListener('change', function () { safely(switchView); });
	}
	paintFocus();
	paintAlerts();
})();
