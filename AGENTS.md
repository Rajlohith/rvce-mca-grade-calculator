# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository. Keep changes small, match the style of the file you are editing, and read the rules below before touching anything: several of them fail silently.

## What this project is

An unofficial CIE / SEE / final-grade / SGPA / CGPA calculator for RVCE MCA students, covering the **2024** and **2026** schemes. It is a static site: plain HTML, plain CSS, vanilla JavaScript. No framework, no client-side router, no bundler, no transpiler. Hosted on Firebase Hosting (live: https://rvce-mca-grade-calc.web.app/), with an optional Docker/nginx image and an Azure Static Web Apps config.

It is **not** an official RVCE tool and must never present itself as one. Keep the disclaimer.

## Commands

```bash
npm ci                         # installs Terser, the only dev dependency (or: npm install)
npm run build                  # build-css.mjs then build-js.mjs: regenerates css/app.css and every *.min.js
python3 -m http.server 8080    # serve locally; Google Sign-In, Save Progress and the service worker need http(s), not file://
python3 scripts/pdf-toc.py     # rebuilds data/pdf-toc.json from the PDFs in docs/ (needs poppler's pdftotext)
```

There is no test suite and no dev server. CI (`.github/workflows/ci.yml`) runs `npm run build` and then `node --check` on every `.js` file. Node 18 or newer is enough to build.

## Where things live

- `index.html` (project root, must stay there) and `pages/*.html` (one file per page).
- `js/` readable sources, each with a generated `*.min.js` sibling; `js/pages/` has the per-page scripts. The pages load the `.min.js` files.
- `js/engine.js` pure calculation functions (no DOM at all). `js/grading.js` grade bands and helpers. `js/course-picker.js` course cards.
- `data/courses.json` (2024) and `data/courses-2026.json` (2026): the only source of course names, credits and CIE/SEE structure. Mirrored by hand into `js/data.js` and `js/data-2026.js`.
- `css/variables.css`, `base.css`, `layout.css`, `components.css` are bundled into `css/app.css`. `css/pdf-viewer.css` is separate and is not part of that bundle.
- `js/pdf-viewer.js` (small loader) + `js/pdf-viewer-core.js` (the reader) + vendored pdf.js in `js/vendor/pdfjs/`. PDFs are in `docs/`.
- `sw.js` service worker, `manifest.webmanifest`, `firebase.json` (headers + CSP), `firestore.rules`, `staticwebapp.config.json`, `docker/nginx.conf`, `Dockerfile`.

## Rules that are easy to break

1. **Edit sources, never generated files.** Never hand-edit `*.min.js` or `css/app.css`. After any change to a source, run `npm run build` and commit the regenerated files with it.
2. **Bust caches by hand.** There are no hashed filenames. After changing a built asset, bump the `?v=` query string on every `<script>` / `<link>` that loads it (all affected HTML pages), and bump `CACHE_VERSION` in `sw.js`. The PDF viewer assets are loaded from inside `js/pdf-viewer.js`: bump `CSS_URL` / `CORE_URL` there, plus the `?v=` on its `<script>` tag in `index.html`.
3. **Course data is changed in two places.** Edit `data/courses.json` (or `courses-2026.json`) and make the identical change in the JS mirror. No script generates the mirror. The `meta` text may differ only in dash characters. Course credits per semester must sum to that semester's `totalCredits`, and the program total is 80.
4. **No manual course entry, ever.** Course names, credits and CIE/SEE structure come only from the data files. Corrections go into the data, not into calculator forms.
5. **2024 and 2026 are separate code paths** (`computeCIE` vs `computeCIE26`, etc.). A change for one scheme must not alter the other. 2026 saved-progress keys are prefixed (`cie-see:2026:<sem>`, `final-grade:2026:<sem>`, `final-gpa:2026:<sem>`, `cgpa-2026`) because course codes repeat across schemes.
6. **Rules live in `js/engine.js`.** The `passingStandards` block in `data/courses*.json` (mirrored in `js/data*.js`) documents the same floors but is **not read by any code**; `js/engine.js` is the only source of truth. If you change a floor in the engine, update that block in all four files (and their `.min.js`) so they keep agreeing.
7. **Keep `js/engine.js` pure.** No DOM access. Page scripts render results themselves.
8. **Content-Security-Policy.** `script-src` allows `'self'`, two `sha256-` hashes (the two inline scripts in the HTML pages) and a few Google/Firebase hosts. If you change an inline script, its hash changes: update the CSP in **both** `firebase.json` and `staticwebapp.config.json`. Prefer moving code to an external `.js` file. Do not add a third-party host without updating the CSP in both files.
9. **Security and privacy.** Never commit secrets (`.env*`, service account keys). The Firebase web config in client code is public by design; protection comes from Auth and `firestore.rules`, so never loosen those rules. Student data is one document per student (`userMarks/{uid}`). Do not add tracking; Firebase Analytics is loaded lazily and must stay optional.
10. **Do not change `LICENSE` or `NOTICE`.** The project is Apache-2.0.
11. **No new build tooling.** No frameworks, bundlers, TypeScript or transpilers. Plain files must keep working when opened directly.

## PDF viewer notes

- Only keys in the `DOCS` map in `js/pdf-viewer.js` can be opened: `syllabus-2024`, `handbook-2024`, `syllabus-2026`, `handbook-2026`. Links use `data-pdf="<key>"`; `#pdf=<key>` deep-links.
- The sidebar Contents tab reads `data/pdf-toc.json`. If you replace or edit a PDF in `docs/`, re-run `python3 scripts/pdf-toc.py`, read its report, and fix the transcribed entries in that script if it complains. PDFs with no entry there fall back to their own bookmarks.
- Syllabus PDFs: PDF page = printed page + 13. The `page` field in the course data is the printed page.

## Definition of done

- `npm run build` ran and the regenerated files are included.
- `node --check` passes on changed JS (CI does this for all files).
- Cache-busting versions bumped where a built asset changed.
- Checked in a browser at phone width and desktop width, in both light and dark theme, for **both schemes** if calculation or data code changed.
- `README.md` updated if behaviour, structure or commands changed; `sitemap.xml` updated if a page was added.
- No unrelated reformatting. One logical change per commit, with a clear message.

## Style

Vanilla JavaScript in the style of the surrounding file (the PDF viewer is deliberately ES5-style `var` code; the calculators use `const` and arrow functions). Plain CSS using the existing variables. Small files, no dependencies.
