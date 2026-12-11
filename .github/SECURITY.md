# Security Policy

Thank you for helping keep this project and its users safe. This is a free, open-source student project maintained by one person, so reports are handled on a best-effort basis.

## Supported versions

Only the latest code on the `main` branch, which is what is deployed at https://rvce-mca-grade-calc.web.app/, receives security fixes.

## How to report a vulnerability

Please report privately. **Do not open a public issue or pull request for a security problem.**

1. Preferred: use GitHub's private reporting at https://github.com/Rajlohith/rvce-mca-grade-calculator/security/advisories/new
2. Or email brlohithraj.mca25@rvce.edu.in with the subject "Security: RVCE MCA Grade Calculator".

Please include what you found, the page or file involved, steps to reproduce, and the impact you think it has. Screenshots or a short proof of concept help. Do not include other students' personal data in a report.

You can expect an acknowledgement within about 7 days and an update once the issue has been looked at. There is no bug bounty.

## What is in scope

- The deployed site and this repository's code.
- Cross-site scripting or other injection in the calculators, the PDF viewer or any page.
- Weaknesses in `firestore.rules`, Google Sign-In handling, or the service worker (`sw.js`) that could expose or alter another student's saved data.
- Problems with the Content-Security-Policy or other security headers in `firebase.json` and `staticwebapp.config.json`.
- Secrets accidentally committed to the repository.

## What is out of scope

- A wrong course, credit, mark or grade rule. That is a data error, not a vulnerability: please use the "Course data error" issue template.
- The Firebase web configuration (API key, project ID) appearing in client code. This is public by design; access is protected by Firebase Authentication and the Firestore rules.
- Vulnerabilities in Google, Firebase, or RVCE systems themselves. Report those to the owners.
- Denial-of-service testing, automated high-volume scanning, social engineering, or physical attacks.
- Reports that need a rooted or jailbroken device, or an already compromised account or browser.

## Safe harbour

If you act in good faith, stay within this policy, avoid privacy violations and service disruption, access only your own data, and give a reasonable time to fix an issue before disclosing it, I will not pursue action against you for your research.

## Disclosure

Please keep details private until a fix is deployed. Once fixed, I am happy to credit you in the advisory (or keep you anonymous, your choice).
