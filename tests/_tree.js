// The files under a directory, for the lint tests that read the app's sources.
//
//   walk(dir, { keep: (path) => bool, skip: ['vendor'] })  every file below dir that keep accepts, depth first,
//                                                          not entering a directory named in skip (default: vendor)
'use strict';
const fs = require('fs');
const path = require('path');

function walk(dir, opts) {
	const keep = (opts && opts.keep) || (() => true);
	const skip = (opts && opts.skip) || ['vendor'];
	const out = [];
	(function visit(d) {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) { if (!skip.includes(e.name)) { visit(p); } } else if (keep(p)) { out.push(p); }
		}
	}(dir));
	return out;
}

module.exports = { walk };
