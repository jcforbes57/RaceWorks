# dockview-core 8.11.1 (vendored)

The docking layout of the run sheet's control screen (`/strategy/{id}/screen`, public/js/screen.js).

- `dockview-core.min.js`: `dist/dockview-core.min.noStyle.js` from the npm package `dockview-core@8.11.1`
  (`npm pack dockview-core@8.11.1`), unchanged. Exposes `window['dockview-core']`.
- `dockview.css`: the stylesheet that package's styled bundle (`dist/dockview-core.min.js`) injects at load,
  saved as a file so the page loads it like any other stylesheet.
- `LICENSE.md`: the package's MIT licence.

To update: `npm pack dockview-core@<version>`, replace the two files the same way, and check the
control screen (tabs, splits, floating windows, pop-outs).
