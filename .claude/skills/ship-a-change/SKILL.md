---
name: ship-a-change
description: Finish and ship any change to this site's JavaScript, CSS or HTML assets. Use after editing files in js/, css/, pages/ or index.html, or when asked to "build", "release", "bump versions" or "fix stale cache". Rebuilds minified files and bumps the manual cache-busting versions.
---

# Ship a change

This project has no hashed filenames, so a change only reaches users if the generated files are rebuilt and the versions are bumped by hand. Follow these steps in order.

## 1. Edit only sources
Never edit `*.min.js` or `css/app.css` by hand. They are generated from `js/**/*.js` and the four CSS sources (`variables.css`, `base.css`, `layout.css`, `components.css`).

## 2. Build
```bash
npm ci          # first time only
npm run build   # css/app.css, then every js/**/*.min.js
```

## 3. Bump cache-busting versions
1. Find every tag that loads a file you changed:
   ```bash
   grep -rn "app.css?v=\|\.min\.js?v=" index.html pages/*.html
   ```
   Increase the `?v=` value on each matching tag, in **every** HTML page that loads it.
2. Bump `CACHE_VERSION` in `sw.js` (for example `mca-calc-v30` to `mca-calc-v31`).
3. PDF viewer assets are loaded from inside `js/pdf-viewer.js`. If you changed `css/pdf-viewer.css` or `js/pdf-viewer-core.js`, bump `CSS_URL` and `CORE_URL` in `js/pdf-viewer.js`, rebuild, and bump the `?v=` on the `pdf-viewer.min.js` tag in `index.html`.

## 4. Check
```bash
find . -name "*.js" -not -path "./node_modules/*" -not -path "./.git/*" -print0 | xargs -0 -n1 node --check
python3 -m http.server 8080    # then open http://localhost:8080
```
Look at the affected pages at phone width and desktop width, in light and dark theme. If calculation or data code changed, test **both** the 2024 and 2026 schemes.

## 5. If you edited an inline `<script>` in an HTML page
Its CSP hash changed. Update the `sha256-` entry in `script-src` in both `firebase.json` and `staticwebapp.config.json`, or the script will be blocked in production. Better: move the code to an external `.js` file.

## 6. Finish
Update `README.md` if behaviour or structure changed. Commit sources and generated files together, with a clear message.
