#!/usr/bin/env python3
"""
Builds data/pdf-toc.json: the sidebar "Contents" for the four PDFs in docs/.

Why: the PDFs carry no usable bookmarks (the 2024 handbook only has leftovers
from how it was merged), so the viewer's Contents tab was empty or wrong. The
printed contents / index pages DO exist, so they are transcribed below, with
the PRINTED page numbers, and this script converts them to PDF page numbers.

Every entry is then checked against the real page text (course code or section
heading). If a heading really sits on a neighbouring page, the page where it
actually is wins and the difference is printed. Nothing is guessed silently.

Needs: python3 and `pdftotext` (poppler-utils).
Run from the project root:   python3 scripts/pdf-toc.py
When a PDF is replaced: update the transcribed data below, re-run, read the report.

Output format (data/pdf-toc.json):
  { "<viewer key>": [ { "t": title, "c": optional code, "p": PDF page (1-based),
                        "k": optional children [...] } ] }
"""
import json, re, subprocess, sys, os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
DOCS = os.path.join(ROOT, 'docs')
OUT = os.path.join(ROOT, 'data', 'pdf-toc.json')

FILES = {
    'syllabus-2024': 'MCA-2024-Scheme-Syllabus.pdf',
    'handbook-2024': 'PG-2024-Scheme-Handbook.pdf',
    'syllabus-2026': 'MCA-2026-Scheme-Syllabus.pdf',
    'handbook-2026': 'PG-2026-Scheme-Handbook.pdf',
}
# PDF page = printed page + OFFSET (printed page 1 starts on PDF page OFFSET+1)
OFFSET = {'syllabus-2024': 13, 'syllabus-2026': 13, 'handbook-2024': 0, 'handbook-2026': 6}

# ---------------------------------------------------------------- syllabus index
# (code, title, printed page) ; a 4th item = list of elective children
S2024 = [
    ('Semester I', [
        ('MMA211TD', 'Discrete Mathematics and Probability Theory', 1),
        ('MCA112IA', 'Web Application Development', 3),
        ('MCA113IA', 'Object Oriented Programming using Java', 6),
        ('MCA114AX', 'Professional Elective Course (Group-A)', 9, [
            ('MCA114A1', 'Data Science', 9),
            ('MCA114A2', 'Computer Networks Concepts', 13)]),
        ('MCA415SL', 'Skill Lab', 16),
        ('HSS116EL', 'Technical English', 18),
        ('MMA001TA', 'Bridge Course Mathematics', 20)]),
    ('Semester II', [
        ('MCA221IA', 'Mobile Application Development', 22),
        ('MCA222TB', 'Analysis and Design of Algorithms', 25),
        ('MCA223TB', 'Agile Software Development', 27),
        ('MCA224BX', 'Professional Elective Course (Group-B)', 29, [
            ('MCA224B1', 'Data Analytics', 29),
            ('MCA224B2', 'Business Intelligence & Visualization', 33),
            ('MCA224B3', 'Internet of Things Applications', 37),
            ('MCA224B4', 'Cloud Computing', 41)]),
        ('MCA225CX', 'Professional Elective Course (Group-C)', 44, [
            ('MCA225C1', 'Cyber Security', 44),
            ('MCA225C2', 'Gen-AI', 46),
            ('MCA225C3', 'Extended Reality', 48),
            ('MCA225C4', 'Software Testing', 50)]),
        ('MIM426RT', 'Research Methodology (NPTEL)', 52),
        ('MCA427DL', 'Design Thinking lab', 53)]),
    ('Semester III', [
        ('MCA261IA', 'Full Stack Application Development', 55),
        ('MCA262IA', 'DevOps Automation', 58),
        ('MCA263DX', 'Professional Elective Course (Group-D)', 61, [
            ('MCA263D1', 'Advanced IoT', 61),
            ('MCA263D2', 'Deep Learning', 64),
            ('MCA263D3', 'Advanced Computer Networks', 66),
            ('MCA263D4', 'Principles UI/UX Design', 68)]),
        ('MCA461P', 'Minor Project', 70),
        ('MCA462N', 'Internship', 71)]),
    ('Semester IV', [
        ('MCA491P', 'Major Project', 73),
        ('MCA492L', 'Technical Seminar', 75),
        # the printed index labels this block "Group-D" by mistake; its parent row is Group-E
        ('MCA293EX', 'Professional Elective Course (Group-E)', 76, [
            ('MCA293E1', 'Digital Marketing', 76),
            ('MCA293E2', 'AI in Practice', 78),
            ('MCA293E3', 'IT Security', 80),
            ('MCA293E4', 'Project Management', 82)])]),
]

S2026 = [
    ('Semester I', [
        ('MMA211TD', 'Discrete Mathematics and Probability Theory', 1),
        ('MCA112IA', 'Web Application Development', 3),
        ('MCA115TB', 'AI Fundamentals', 7),
        ('MCA117IA', 'Data structures using Python', 9),
        ('MCA114AX', 'Professional Elective Course (Group-A)', 12, [
            ('MCA114A1', 'Data Science', 12),
            ('MCA114A2', 'Computer Networks Concepts', 16)]),
        ('HSS116EL', 'Technical English', 19),
        ('MMA001TA', 'Bridge Course Mathematics', 21)]),
    ('Semester II', [
        ('MCA224IA', 'Object Oriented Programming using Java with Spring Boot', 23),
        ('MCA221IA', 'Mobile Application Development', 26),
        ('MCA222IA', 'Design and Analysis of Algorithms', 29),
        ('MCA223TB', 'Agile Software Development', 32),
        ('MCA225CX', 'Professional Elective Course (Group-C)', 35, [
            ('MCA225C1', 'Cyber Security', 35),
            ('MCA225C2', 'Gen-AI', 37),
            ('MCA225C3', 'Extended Reality', 39),
            ('MCA225C4', 'Software Testing', 42)]),
        ('MIM426RT', 'Research Methodology (NPTEL)', 45),
        ('MCA427DI', 'Innovative Design Thinking lab', 46)]),
    ('Semester III', [
        ('MCA261IA', 'Full Stack Application Development', 48),
        ('MCA262IA', 'DevOps Automation', 51),
        ('MCA233TB', 'AI Product & Project Management', 54),
        # the printed index labels this block "Group-B" by mistake; its parent row is Group-E
        ('MCA234EX', 'Professional Elective Course (Group-E)', 57, [
            ('MCA234EA', 'Business Intelligence & Visualization Practices', 57),
            ('MCA234EB', 'Internet of Things', 61),
            ('MCA234EC', 'Cloud Computing Applications', 65),
            ('MCA234ED', 'Agentic AI (Industry Elective)', 68)]),
        ('MCA263DX', 'Professional Elective Course (Group-D)', 71, [
            ('MCA263D2', 'Deep Learning', 71),
            ('MCA263D3', 'Advanced Computer Networks', 74),
            ('MCA263D4', 'Principles UI/UX Design', 76),
            ('MCA263D5', 'E-Marketing', 79)]),
        ('MCA461P', 'Minor Project', 82)]),
    ('Semester IV', [
        ('MCA442P', 'Major Project', 84),
        ('MCA443N', 'Project Internship', 86)]),
]

# ---------------------------------------------------------------- handbook contents
# (section no, heading, [(sub no, title, first printed page)])
H2024 = [
    ('1', 'Profile of the Institution', [
        ('1.1', 'Rashtreeya Sikshana Samithi Trust', 6),
        ('1.2', 'RV College of Engineering', 6),
        ('1.3', 'Outcome Based Education (OBE) with focus on Experiential Learning (EL)', 7),
        ('1.4', 'Inter-disciplinary Research & Innovation', 7),
        ('1.5', 'Industry-Institute-Interaction & Placement', 9),
        ('1.6', 'Student Activities', 10),
        ('1.7', 'Entrepreneurship Cell', 10),
        ('1.8', 'International Collaborations', 10),
        ('1.9', 'Environment & Sustainability', 12),
        ('1.10', 'Governance', 12),
        ('1.11', 'Programs offered by the institution', 13)]),
    ('2', 'Admission Process', [
        ('2.1', 'Eligibility Rules for Admission to Master of Technology Program (M.Tech)', 15),
        ('2.2', 'Eligibility Rules for Admission to Master of Computer Applications Program (MCA)', 15),
        ('2.3', 'Program Duration for M.Tech / MCA Program', 16),
        ('2.4', 'Nomenclature of PG. Programs', 16)]),
    ('3', 'Academic Planning', [
        ('3.1', 'Academic Planning for PG Program', 17),
        ('3.2', 'Semester Registration/Dropping/Withdrawal of Courses', 18),
        ('3.3', 'Attendance Requirement', 19),
        ('3.4', 'Termination from the Program', 20),
        ('3.5', 'Semester Scheme', 20),
        ('3.6', 'Credit Structure', 21),
        ('3.7', 'Credits Requirement for PG Programs', 22)]),
    ('4', 'Assessment and Evaluation System', [
        ('4.1', 'Achievement Testing', 23),
        ('4.2', 'Continuous Internal Evaluation (CIE)', 24),
        ('4.3', 'Grading System', 29),
        ('4.4', 'Passing Standards', 31),
        ('4.5', 'Schedule of Examinations', 32),
        ('4.6', 'Vertical Progression', 32),
        ('4.7', 'Paper Viewing Process (PVP)', 33),
        ('4.8', 'Malpractice', 33),
        ('4.9', 'Rejection of Results', 34),
        ('4.10', 'Grade Cards', 34),
        ('4.11', 'Percentage Equivalence of Grade Points', 34),
        ('4.12', 'Graduation Ceremony', 35)]),
    ('5', 'Value Added Courses & Services', [
        ('5.1', 'Finishing School', 37),
        ('5.2', 'Professional Societies', 37),
        ('5.3', 'Scholarship facility', 37),
        ('5.4', 'Library and Information Centre', 39),
        ('5.5', 'Placement and Training', 41),
        ('5.6', 'Hostel Facility', 41)]),
    ('6', 'Extra Curricular Activities', [
        ('6.1', 'Cultural Activity Teams', 43),
        ('6.2', 'Innovative Teams', 45),
        ('6.3', 'NCC Activities', 45),
        ('6.4', 'NSS Activities', 46)]),
    ('7', 'Disciplinary Measures', [
        ('7.1', 'General Discipline', 48),
        ('7.2', 'Anti-Ragging Rules', 48),
        ('7.3', 'Dress Code', 49),
        ('7.4', 'Mobile Phone', 49),
        ('7.5', 'Security Issues', 49),
        ('7.6', 'Support Services', 50)]),
]

# 2026: where the contents page gives a range ("4-5") the first page is used
H2026 = [
    ('1', 'Profile of the Institution', [
        ('1.1', 'Rashtreeya Sikshana Samithi Trust', 1),
        ('1.2', 'RV College of Engineering', 2),
        ('1.3', 'Programs offered by the institution', 3),
        ('1.4', 'Outcome Based Education (OBE)', 4),
        ('1.5', 'Inter-disciplinary Research & Innovation', 5),
        ('1.6', 'Industry Institute Interaction & Placement', 12),
        ('1.7', 'Entrepreneurship Cell', 13),
        ('1.8', 'Student Activities', 14),
        ('1.9', 'International Collaborations', 14),
        ('1.10', 'Environment & Sustainability', 17),
        ('1.11', 'Governance', 18)]),
    ('2', 'Admission Process', [
        ('2.1', 'Eligibility Rules for Admission to Master of Technology Program (M.Tech)', 20),
        ('2.2', 'Eligibility Rules for Admission to Master of Computer Applications Program (MCA)', 20),
        ('2.3', 'Program Duration for M. Tech / MCA Program', 21),
        ('2.4', 'Nomenclature of PG. Programs', 21)]),
    ('3', 'Academic Planning', [
        ('3.1', 'Academic Planning for PG Program', 22),
        ('3.2', 'Semester Registration/Dropping/Withdrawal of Courses', 23),
        ('3.3', 'Attendance Requirement', 24),
        ('3.4', 'Termination from the Program', 25),
        ('3.5', 'Semester Scheme', 26),
        ('3.6', 'Credit Structure', 26),
        ('3.7', 'Credits Requirement for PG Programs', 27)]),
    ('4', 'Assessment and Evaluation System', [
        ('4.1', 'Assessment', 28),
        ('4.2', 'Continuous Internal Evaluation (CIE)', 29),
        ('4.3', 'Grading System', 34),
        ('4.4', 'Passing Standards', 36),
        ('4.5', 'Schedule of Examinations', 37),
        ('4.6', 'Vertical Progression', 37),
        ('4.7', 'Paper Viewing Process (PVP)', 38),
        ('4.8', 'Malpractice', 38),
        ('4.9', 'Rejection of Results', 39),
        ('4.10', 'Grade Cards', 39),
        ('4.11', 'Percentage Equivalence of Grade Points', 39),
        ('4.12', 'Graduation Ceremony', 40),
        ('4.13', 'Award and Ranks', 40),
        ('4.14', 'Integrated PhD Program', 41)]),
    ('5', 'Value Added Courses & Services', [
        ('5.1', 'Finishing School', 42),
        ('5.2', 'Professional Societies', 42),
        ('5.3', 'Scholarship facility', 42),
        ('5.4', 'Library and Information Centre', 44),
        ('5.5', 'Placement and Training', 46),
        ('5.6', 'Hostel Facility', 46)]),
    ('6', 'Co/Extra Curricular Activities', [
        ('6.1', 'Cultural Activity Teams', 48),
        ('6.2', 'Innovative Teams', 51),
        ('6.3', 'NCC Activities', 53),
        ('6.4', 'NSS Activities', 55)]),
    ('7', 'Disciplinary Measures', [
        ('7.1', 'General Discipline', 59),
        ('7.2', 'Anti-Ragging Rules', 60),
        ('7.3', 'Dress Code', 61),
        ('7.4', 'Mobile Phone', 61),
        ('7.5', 'Security Issues', 61),
        ('7.6', 'Support Services', 62)]),
]

# ---------------------------------------------------------------- helpers
problems = []
notes = []

def load_pages(fname):
    raw = subprocess.run(['pdftotext', '-layout', os.path.join(DOCS, fname), '-'],
                         capture_output=True, check=True).stdout.decode('utf-8', 'replace')
    pages = raw.split('\f')
    if pages and not pages[-1].strip():
        pages.pop()
    return pages

def squash(s):            # for code lookups: layout wraps ("Course  : MCA112IA")
    return re.sub(r'\s+', '', s)

def words_re(text, n=4):  # first few words, any spacing/punctuation between them
    ws = re.findall(r'[A-Za-z0-9]+', text)[:n]
    return r'\W+'.join(re.escape(w) for w in ws)

def clamp(p, count):
    return max(1, min(count, p))

def title_ok(page_text, title):
    ws = [w.lower() for w in re.findall(r'[A-Za-z0-9]+', title)][:3]
    t = ' '.join(re.findall(r'[A-Za-z0-9]+', page_text.lower()))
    return all(w in t for w in ws)

# ---------------------------------------------------------------- builders
def build_syllabus(key, index, pages):
    off, out = OFFSET[key], []
    for sem, courses in index:
        kids = []
        for c in courses:
            code, title, pr = c[0], c[1], c[2]
            node = {'t': title, 'c': code}
            if len(c) > 3:      # an elective group: it has no page of its own, it opens at its first elective
                node['k'] = []
                for cc, ct, cp in c[3]:
                    pg = check_course(key, pages, cc, ct, clamp(cp + off, len(pages)), cp)
                    node['k'].append({'t': ct, 'c': cc, 'p': pg})
                node['p'] = node['k'][0]['p']
            else:
                node['p'] = check_course(key, pages, code, title, clamp(pr + off, len(pages)), pr)
            kids.append(node)
        out.append({'t': sem, 'p': kids[0]['p'], 'k': kids})
    return out

def check_course(key, pages, code, title, pdf_page, printed):
    """The course page starts with 'Course Code : <code>'. Look near the expected page."""
    for cand in [pdf_page, pdf_page - 1, pdf_page + 1, pdf_page - 2, pdf_page + 2]:
        if 9 <= cand <= len(pages) and code in squash(pages[cand - 1]):
            if cand != pdf_page:
                notes.append('%s %s: printed p.%d -> expected PDF p.%d but code is on p.%d (using p.%d)'
                             % (key, code, printed, pdf_page, cand, cand))
            return cand
    # Some pages are scanned/odd (e.g. the NPTEL course). Accept if the title words are on the page.
    if title_ok(pages[pdf_page - 1], title):
        notes.append('%s %s: code text not found, accepted by title on PDF p.%d' % (key, code, pdf_page))
        return pdf_page
    notes.append('%s %s: NOT VERIFIED on PDF p.%d (kept the offset page)' % (key, code, pdf_page))
    problems.append((key, code))
    return pdf_page

def build_handbook(key, data, pages):
    off, out, last = OFFSET[key], [], 1
    body_start = clamp(data[0][2][0][2] + off, len(pages))      # page of the first numbered heading, 1.1
    for num, head, subs in data:
        kids = []
        for sn, title, pr in subs:
            exp = clamp(pr + off, len(pages))
            # 1) number + first words of the title, 2) number at the start of a line followed by a capital
            #    (body headings are often worded differently: "CREDITS STRUCTURE" vs "Credit Structure").
            #    The contents pages themselves (before the first body page) never count.
            rx_full = re.compile(r'(?m)^\s*' + re.escape(sn) + r'\.?\s+' + words_re(title, 2), re.I)
            rx_num = re.compile(r'(?m)^\s*' + re.escape(sn) + r'(?![\d])\.?\s+[A-Z]')
            found = None
            cands = [c for c in [exp, exp - 1, exp + 1, exp - 2, exp + 2] if body_start <= c <= len(pages)]
            for rx in (rx_full, rx_num):
                found = next((c for c in cands if rx.search(pages[c - 1])), None)
                if found: break
            if found is None:
                notes.append('%s %s "%s": heading not found near PDF p.%d (kept the offset page)' % (key, sn, title, exp))
                problems.append((key, sn))
                found = exp
            elif found != exp:
                notes.append('%s %s: contents says p.%d (PDF p.%d) but heading is on PDF p.%d (using that)' % (key, sn, pr, exp, found))
            kids.append({'t': sn + ' ' + title, 'p': found})
        # the section heading ("2. ADMISSION PROCESS") sits on or just before its first subsection
        first = kids[0]['p']
        rx = re.compile(r'(?m)^\s*' + re.escape(num) + r'\.\s+' + words_re(head, 3), re.I)
        sec = next((c for c in [first, first - 1, first - 2] if c >= 1 and rx.search(pages[c - 1])), first)
        out.append({'t': num + '.0 ' + head, 'p': sec, 'k': kids})
        last = max(last, kids[-1]['p'])
    # Annexure: has no page number in the contents; find it after the last listed section
    for i in range(last, len(pages) + 1):
        t = pages[i - 1]
        if re.search(r'ANNEXURE', t, re.I) and re.search(r'KEY\s+EXECUTIVES', t, re.I):
            out.append({'t': 'Annexure-I: Key Executives', 'p': i})
            break
    else:
        notes.append('%s: Annexure-I page not found, left out' % key)
        problems.append((key, 'annexure'))
    return out

def main():
    result = {}
    for key, fname in FILES.items():
        pages = load_pages(fname)
        if key.startswith('syllabus'):
            result[key] = build_syllabus(key, S2024 if key.endswith('2024') else S2026, pages)
        else:
            result[key] = build_handbook(key, H2024 if key.endswith('2024') else H2026, pages)
        n = sum(1 + len(x.get('k', [])) + sum(len(y.get('k', [])) for y in x.get('k', [])) for x in result[key])
        print('%-14s %3d PDF pages, %3d contents entries' % (key, len(pages), n))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, separators=(',', ':'))
    print('\nwrote', os.path.relpath(OUT, ROOT))
    if notes:
        print('\nNOTES (%d):' % len(notes))
        for n in notes:
            print('  -', n)
    if problems:
        print('\n%d entries could not be verified against the PDF text.' % len(problems))
        sys.exit(1)
    print('\nAll entries verified against the PDF text.')

if __name__ == '__main__':
    main()
