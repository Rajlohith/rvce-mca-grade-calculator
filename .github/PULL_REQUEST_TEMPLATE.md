## What does this change?

<!-- One or two sentences. Link the issue it fixes, e.g. "Fixes #12". -->

## Type of change

- [ ] Bug fix
- [ ] Course data correction (include the document and page that proves it)
- [ ] New feature
- [ ] Documentation only
- [ ] Other:

## Checklist

- [ ] I edited readable sources only (not `*.min.js` or `css/app.css`) and ran `npm run build`
- [ ] The regenerated files are included in this PR
- [ ] I bumped the `?v=` on every tag that loads a changed file, and `CACHE_VERSION` in `sw.js`
- [ ] If I changed course data, I changed `data/courses*.json` **and** the matching `js/data*.js` mirror identically, and each semester's credits still add up (program total 80)
- [ ] I did not add manual course entry; corrections live in the data files
- [ ] If I changed an inline `<script>`, I updated its CSP hash in `firebase.json` and `staticwebapp.config.json`
- [ ] I tested the affected pages on a phone-sized screen and on desktop, in light and dark theme
- [ ] If calculation or data code changed, I tested **both** the 2024 and 2026 schemes
- [ ] I updated `README.md` (and `llms-full.txt` if course data or rules changed) where needed
- [ ] No secrets, personal data or students' marks are included

## Screenshots or notes for the reviewer

<!-- Before/after screenshots help for anything visual. -->
