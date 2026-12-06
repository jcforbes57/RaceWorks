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
 *   an HTML page with status < 400 (form errors)     → 'document': show that page
 *   an error status (403, 419, 500…) or empty reply  → 'error': keep this page, say why
 *   anything else (a download, JSON)                 → 'none': keep this page, say so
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

	/**
	 * A query as a page sees it: parameters sorted, empty ones dropped. A GET
	 * filter form sends every field (?show=open&kind=) while the server's
	 * links leave the empty ones out (?show=open): the same page.
	 */
	function query(u) {
		var pairs = [];
		u.searchParams.forEach(function (v, k) { if (v !== '') { pairs.push([k, v]); } });
		pairs.sort(function (p, q) { return p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0; });
		return pairs.map(function (p) { return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]); }).join('&');
	}

	/**
	 * The same page: origin, path and query match (query() above); the hash
	 * is ignored. A trailing slash still makes a different path.
	 */
	function samePage(a, b) {
		var x = parse(a);
		var y = x && parse(b, x.href);
		if (!x || !y) { return false; }
		return x.origin === y.origin && x.pathname === y.pathname && query(x) === query(y);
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
	 * reply: {status, location, redirected, url, contentType, disposition, stay, empty}
	 *   location: X-RW-Location ('' or null when absent)
	 *   empty: the body is empty (or only whitespace)
	 *   redirected, url: fetch followed a redirect the server didn't convert
	 *   stay: the form has data-rw-stay (treat any redirect as this page)
	 * Returns {kind: 'replace'|'assign'|'document'|'error'|'none', url}.
	 * An error page is never written over this one: the page's own scripts
	 * would keep running behind it, and Back would leave instead of
	 * returning here.
	 */
	function classify(currentHref, reply) {
		var to = reply.location ? parse(reply.location, currentHref)
			: (reply.redirected && reply.url ? parse(reply.url, currentHref) : null);
		if (to) {
			return { kind: reply.stay || samePage(currentHref, to.href) ? 'replace' : 'assign', url: to.href };
		}
		if (reply.status >= 400 || (reply.status !== 204 && reply.empty)) {
			return { kind: 'error', url: null };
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
	 * What to tell the person when an action got status back instead of a
	 * page (0: no answer at all). reload: offer a Reload button (a reload
	 * also takes a signed-out person to the sign-in page).
	 */
	function problemFor(status) {
		if (!status) { return { text: 'No connection: this may not have been saved. Check, then try again.', reload: false }; }
		if (status === 401 || status === 419) { return { text: 'This page has expired (you may have been signed out). Nothing was saved: reload, then try again.', reload: true }; }
		if (status === 403) { return { text: 'You don\'t have permission to do that.', reload: false }; }
		if (status === 404) { return { text: 'That is no longer here (deleted on another device?). Reload to see the page as it is now.', reload: true }; }
		if (status === 429) { return { text: 'Too many tries at once. Wait a moment, then try again.', reload: false }; }
		if (status < 400) { return { text: 'Done, but this page can\'t show the result. Reload to see it.', reload: true }; }
		return { text: 'The server had a problem (' + status + '): this may not have been saved. Reload, check, then try again.', reload: true };
	}

	/**
	 * The scroll position and focus saved before a reload, if it belongs to
	 * this page and is fresh. saved: {href, y, focus, anchor, t}; anchor:
	 * {key, top}, an element and where it was in the viewport.
	 */
	function restoreState(saved, nowMs, href) {
		if (!saved || typeof saved.t !== 'number' || nowMs - saved.t > RESTORE_TTL_MS || nowMs < saved.t) { return null; }
		if (!samePage(saved.href, href)) { return null; }
		var a = saved.anchor;
		return { scrollY: Number(saved.y) || 0, focus: saved.focus || null,
			anchor: a && a.key && typeof a.top === 'number' ? a : null };
	}

	/**
	 * Where to scroll so the anchor is back where it was in the viewport
	 * (a flash that came or went above it moves it otherwise): from scrollY,
	 * by how far it now sits from its old place. nowTop: its top now, or
	 * null when it is gone (then the old scrollY).
	 */
	function anchoredScroll(scrollY, anchorTop, nowTop) {
		if (nowTop === null || nowTop === undefined || anchorTop === null || anchorTop === undefined) { return scrollY; }
		return Math.max(0, scrollY + (nowTop - anchorTop));
	}

	return {
		samePage: samePage,
		shouldIntercept: shouldIntercept,
		classify: classify,
		problemFor: problemFor,
		restoreState: restoreState,
		anchoredScroll: anchoredScroll,
		RESTORE_TTL_MS: RESTORE_TTL_MS
	};
}));
