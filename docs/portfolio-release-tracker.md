# Portfolio release tracker

Baseline: 287849cf5e58af157b13844ccd40ebec5652c7a7 (15 December 2026 review).

Status labels: verified by named evidence, partial, or pending. Historical CI is not current deployment verification.

| Priority | Task | Baseline status | Acceptance evidence |
| --- | --- | --- | --- |
| P0 | Prevent implicit OAuth account linking | Containment tests passed: 34 server checks each on SQLite and PostgreSQL in CI run 49515205044; live provider enrollment review pending | SQLite and PostgreSQL regression checks; review existing links and provider configuration before beta |
| P0 | Restore green main CI | Curriculum-browser failed in chapter navigation on 22 October; delayed tutorial regression passed in run 49515752640; next-title mismatch remained; footer now follows rendered sidebar order with stable-ID assertions, full CI pending | All four CI jobs pass, including skipped downstream browser suites |
| P0 | Reverify hosted deployment | Historical hosted smoke passed 22 October; current direct access unverified | Fresh smoke, deployed revision confirmation, disposable account end-to-end test |
| P1 | Class 9 Maths release candidate | Structural and browser checks exist; textbook verification incomplete | Chapter-by-chapter authoritative source review, working navigation and progress |
| P1 | Core learner flow and responsive UX | Historical browser suite passed | Desktop/mobile/tablet manual checks and repeatable browser tests |
| P1 | AI availability and data handling | Fixture-based tests only | Non-sensitive sample, approved quota, graceful unavailable/error behavior |
| P1 | Security and privacy release review | Partial | Auth, authorization, dependency review, safe logs, account deletion, backup readiness |
| P2 | Consenting beta and feedback | Pending | Anonymized real feedback, appropriate permissions, documented fixes |
| P2 | Documentation and demo | Partial | Architecture, testing evidence, honest contribution log, screenshots and demo |

No production writes, database changes, paid API calls or deployment are part of this branch.

Evidence: [CI](https://github.com/shryvjy-coder/ai-study-assistant/actions/runs/39834869984), [hosted smoke](https://github.com/shryvjy-coder/ai-study-assistant/actions/runs/39834869996), [disabled audit controller](https://github.com/shryvjy-coder/ai-study-assistant/actions/runs/49481162625).
