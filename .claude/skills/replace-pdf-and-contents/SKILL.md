---
name: replace-pdf-and-contents
description: Replace, add or rename a syllabus/handbook PDF in docs/ and keep the in-site PDF viewer and its sidebar contents correct. Use when RVCE publishes a revised PDF, when a PDF file is swapped, or when asked to fix the viewer's Contents tab.
---

# Replace a PDF and rebuild its contents

The in-site viewer opens PDFs from `docs/`. Its sidebar Contents tab is read from `data/pdf-toc.json`, which is generated from each PDF's printed contents page by `scripts/pdf-toc.py` (the PDFs have no usable bookmarks of their own).

## 1. Swap the file
Put the new PDF in `docs/` under the same filename, or add a new key (see step 4). Filenames in use: `MCA-2024-Scheme-Syllabus.pdf`, `PG-2024-Scheme-Handbook.pdf`, `MCA-2026-Scheme-Syllabus.pdf`, `PG-2026-Scheme-Handbook.pdf`.

## 2. Re-check the page offsets
In `scripts/pdf-toc.py`, `OFFSET` maps printed page numbers to PDF page numbers (PDF page = printed + offset). Open the new PDF, find where printed page 1 sits, and update the offset for that key if it moved. The syllabi currently use 13; the 2024 handbook 0; the 2026 handbook 6.

## 3. Re-transcribe the contents
Read the new PDF's index/contents page (needs `pdftotext`, from poppler-utils) and update the data lists in the script (`S2024`, `S2026`, `H2024`, `H2026`): titles and **printed** page numbers. Then run:
```bash
python3 scripts/pdf-toc.py
```
Read the report. It checks every entry against the real page text (course code or section heading) and prints a NOTE when a heading is on a different page than the contents page says (the real page wins) and exits non-zero if an entry cannot be verified. Fix the data until it says "All entries verified against the PDF text."

## 4. Adding or renaming a PDF key
Edit the `DOCS` map at the top of `js/pdf-viewer.js`, give the home-page link `data-pdf="<new key>"`, add the key to `FILES` and `OFFSET` in `scripts/pdf-toc.py`, and add its entry lists.

## 5. Update the numbers elsewhere
- `llms.txt` and `llms-full.txt` mention each PDF's page count.
- If course pages moved, the `page` field in `data/courses*.json` (and the JS mirrors) may need updating; see the `update-course-data` skill.

## 6. Ship
Run the `ship-a-change` skill. `data/pdf-toc.json` is a static file fetched by the viewer; bump `CORE_URL` in `js/pdf-viewer.js` if you changed viewer code. Then open each PDF in the viewer, open the sidebar Contents tab, and click a few entries on a phone-sized screen.
