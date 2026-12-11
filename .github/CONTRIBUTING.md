# Contributing

Thanks for wanting to help! This is an unofficial, open-source calculator for RVCE MCA students (2024 and 2026 schemes). Small, careful changes are the most welcome.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). For security problems, see [SECURITY.md](SECURITY.md) instead of opening a public issue.

## The most useful contribution: fixing wrong data

If a course, credit value or CIE/SEE mark looks wrong, please open an issue with the **Course data error** template and name the official document and page that shows the right value. Course data is fixed on purpose (there is no manual course entry), so every correction goes into the data files and is traceable to the syllabus.

## Reporting bugs and suggesting features

Use the **Bug report** or **Feature request** templates. Search existing issues first. Never post your own or anyone else's marks, USN or email in public.

## Setting up

You only need Node.js 18 or newer to rebuild the minified files; to just browse or run the site you do not need it.

```bash
git clone https://github.com/Rajlohith/rvce-mca-grade-calculator.git
cd rvce-mca-grade-calculator
npm ci                         # installs Terser, the only dev dependency
npm run build                  # regenerates css/app.css and every *.min.js
python3 -m http.server 8080    # then open http://localhost:8080
```

Google Sign-In, Save Progress and the service worker need the site served over http(s); the calculators themselves also work if you open `index.html` directly.

## Making a change

1. Fork the repository and create a branch: `git switch -c fix-short-description`
2. Edit the **readable sources** (`js/**/*.js` and the four CSS source files: `variables.css`, `base.css`, `layout.css`, `components.css`). Never hand-edit `*.min.js` or `css/app.css`; they are generated.
3. Run `npm run build` and commit the regenerated files together with your change.
4. Bump the `?v=` query string on every `<script>` / `<link>` tag that loads a changed file (in all HTML pages that use it) and `CACHE_VERSION` in `sw.js`. This project has no hashed filenames, so this is how users get the new files.
5. Test in a browser at phone width and desktop width, in light and dark theme. If you touched calculation or data code, test **both** the 2024 and 2026 schemes.
6. Open a pull request and fill in the checklist.

## Project rules

- **No manual course entry.** Course names, credits and CIE/SEE structure come only from `data/courses.json` (2024) and `data/courses-2026.json` (2026). Those are mirrored by hand in `js/data.js` and `js/data-2026.js`; change both identically, and keep each semester's credits adding up (program total 80).
- **The two schemes are separate code paths.** A change for one must not alter the other.
- **`js/engine.js` stays pure** (no DOM code). The rules it enforces are documented in the README under "Passing Floors & Rounding".
- **Plain web tech only.** Vanilla JavaScript, plain CSS, no frameworks, bundlers or transpilers.
- **Inline scripts are locked by the Content-Security-Policy.** If you change one, update its `sha256-` hash in `firebase.json` and `staticwebapp.config.json`, or prefer moving the code to an external `.js` file.
- **Privacy.** Do not add tracking, and never commit secrets or real students' data.
- **Keep the disclaimer.** The site is not an official RVCE tool and must not look like one.

## Commit messages

Short, clear and in the imperative: `Fix SGPA rounding for 2-credit courses`, `Correct MCA225C2 credits in 2026 data`. One logical change per commit.

## Documentation

If behaviour, structure or commands change, update `README.md`. If course data or grading rules change, also update `llms-full.txt` so it still matches. If you add a page, add it to `sitemap.xml`.

## License

This project is licensed under the [Apache License 2.0](../LICENSE). By submitting a contribution you agree that it is provided under the same license.
