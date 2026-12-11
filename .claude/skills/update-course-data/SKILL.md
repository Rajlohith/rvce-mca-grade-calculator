---
name: update-course-data
description: Correct a course, credit or mark value, or add a new MCA scheme, in this calculator's course data. Use when a student reports a wrong course/credit/CIE/SEE value, when RVCE publishes a new scheme or syllabus, or when asked to edit data/courses.json or courses-2026.json.
---

# Update course data

Course names, credits and CIE/SEE structure come only from `data/courses.json` (2024 scheme) and `data/courses-2026.json` (2026 scheme). The site has no manual course entry, by design.

## 1. Verify against the official document first
Do not change data from memory or from an issue report alone. Open the scheme PDF in `docs/` (`MCA-2024-Scheme-Syllabus.pdf`, `MCA-2026-Scheme-Syllabus.pdf`) and find the course page. In these PDFs PDF page = printed page + 13, and the `page` field in the data is the printed page. Confirm code, title, L-T-P, credits and CIE/SEE marks. If the source is ambiguous, add a `note` on the course instead of guessing.

## 2. Edit the JSON
Course fields: `code`, `title`, `ltp`, `credits`, `type` (`theory`, `theory-lab`, `lab`, `project`, `internship`, `nptel`, `seminar`), `cie`, `see`, `page`, `core`, optional `electives`, `note`, and for 2026 a `model` (for example `theory-50`, `online-lab`, `dtl`). Keep each semester's `totalCredits` equal to the sum of its courses, and the program total at 80.

## 3. Mirror the change by hand
There is no generator. Make the identical change in `js/data.js` (2024) or `js/data-2026.js` (2026). Only the `meta` text may differ (hyphen vs em dash).

## 4. Check consistency
```bash
python3 - <<'PY'
import json, re
for jf, mf, pat in [('data/courses.json','js/data.js',r'window\.MCA\.DATA\s*=\s*(\{.*\})\s*;?\s*$')]:
    d = json.load(open(jf, encoding='utf-8'))
    for sem, s in d['semesters'].items():
        t = sum(c['credits'] for c in s['courses'])
        assert t == s['totalCredits'], (jf, sem, t, s['totalCredits'])
    assert sum(s['totalCredits'] for s in d['semesters'].values()) == d['meta']['totalProgramCredits']
    m = json.loads(re.search(pat, open(mf, encoding='utf-8').read(), re.S).group(1))
    d['meta'], m['meta'] = {}, {}
    print(jf, 'credits OK; mirror identical:', d == m)
PY
```
(The 2026 mirror, `js/data-2026.js`, registers itself in `window.MCA.SCHEMES`, so compare its `semesters` block by eye or adapt the pattern.)

## 5. If the rules, not just the data, changed
Calculation rules live in `js/engine.js` and grade bands in `js/grading.js`. The `passingStandards` block in the JSON lists the same floors for reference but no code reads it, so if you change a floor in the engine, update that block in `data/courses*.json` and `js/data*.js` too (and rebuild). Keep 2024 and 2026 code paths separate (`computeCIE` vs `computeCIE26`).

## 6. Ship
Run the `ship-a-change` skill (build, bump `?v=` and `CACHE_VERSION`). Update `llms-full.txt` so its course tables match, and the FAQ/Guide pages if wording changed.
