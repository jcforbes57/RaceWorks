/*
 * nav-core.js — what to do with a form's reply, without a new history entry
 * for actions that stay on the page. Pure functions; rw.js does the DOM work.
 * Tests: tests/nav-core.test.js.
 *
 * The contract with the server (src/Core/Response.php forScript()): a form
 * sent with the header X-RW-Nav: 1 gets a redirect back as 204 with the
 * target in X-RW-Location. Then:
 *   same page (path and query; the hash may differ)  → 'replace': reload in place
 *   another page                                     → 'assign': a normal navigation
 *   an HTML page instead (form errors, 403, 419…)    → 'document': show that page
 *   anything else (a download, JSON, an empty reply) → 'none'
 * Other scripts can reuse it: RW.send(form) resolves with this classification
 * and leaves the acting to the caller (RW.follow does the default).
 */
(function (root, factory) {
	if (typeof module === 'object' && module.exports) {
		module.exports = factory();
	} else {
		root.RWNav = factory();
	}
}(typeof self !== 'undefined' ? self : this, function () {
	'use strict';

	// How long a saved scroll position waits for the reload that uses it.
	var RESTORE_TTL_MS = 10000;

	function parse(href, base) {
		try { return new URL(href, base); } catch (e) { return null; }
	}

	/** The same page: origin, path and query match; the hash is ignored. */
	function samePage(a, b) {
		var x = parse(a);
		var y = x && parse(b, x.href);
		if (!x || !y) { return false; }
		return x.origin === y.origin && x.pathname === y.pathname && x.search === y.search;
	}

	/**
	 * Should the script send this form itself?
	 * f: {method, target, native, defaultPrevented, busy}
	 *   target: the form's target attribute ('' when none)
	 *   native: the form has data-rw-native (always a plain browser post)
	 *   defaultPrevented: another handler already took the submit
	 *   busy: this form is already being sent
	 */
	function shouldIntercept(f) {
		if (String(f.method || '').toLowerCase() !== 'post') { return false; }
		if (f.target && f.target !== '_self') { return false; }
		return !f.native && !f.defaultPrevented && !f.busy;
	}

	/**
	 * What to do with a reply.
	 * reply: {status, location, redirected, url, contentType, disposition, stay}
	 *   location: X-RW-Location ('' or null when absent)
	 *   redirected, url: fetch followed a redirect the server didn't convert
	 *   stay: the form has data-rw-stay (treat any redirect as this page)
	 * Returns {kind: 'replace'|'assign'|'document'|'none', url}.
	 */
	function classify(currentHref, reply) {
		var to = reply.location ? parse(reply.location, currentHref)
			: (reply.redirected && reply.url ? parse(reply.url, currentHref) : null);
		if (to) {
			return { kind: reply.stay || samePage(currentHref, to.href) ? 'replace' : 'assign', url: to.href };
		}
		if (/attachment/i.test(reply.disposition || '')) {
			return { kind: 'none', url: null };
		}
		if (reply.status !== 204 && /text\/html/i.test(reply.contentType || '')) {
			return { kind: 'document', url: null };
		}
		return { kind: 'none', url: null };
	}

	/**
	 * The scroll position and focus saved before a reload, if it belongs to
	 * this page and is fresh. saved: {href, y, focus, t}.
	 */
	function restoreState(saved, nowMs, href) {
		if (!saved || typeof saved.t !== 'number' || nowMs - saved.t > RESTORE_TTL_MS || nowMs < saved.t) { return null; }
		if (!samePage(saved.href, href)) { return null; }
		return { scrollY: Number(saved.y) || 0, focus: saved.focus || null };
	}

	return {
		samePage: samePage,
		shouldIntercept: shouldIntercept,
		classify: classify,
		restoreState: restoreState,
		RESTORE_TTL_MS: RESTORE_TTL_MS
	};
}));
