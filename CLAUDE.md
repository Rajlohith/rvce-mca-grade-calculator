@AGENTS.md

# Claude Code notes

- Project skills live in `.claude/skills/` (`ship-a-change`, `update-course-data`, `replace-pdf-and-contents`). Use them for those tasks.
- There is no test runner. Verify by running `npm run build`, then serving the site (`python3 -m http.server 8080`) and checking the affected pages in a browser.
