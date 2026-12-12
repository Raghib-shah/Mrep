# M-REP Full Web Functional Check — Report

**Date:** 12 December 2026 · **Scope:** web dashboard in a real headless Chromium (Playwright), every page, every button, every role, two-company isolation. Backend NestJS + PostgreSQL 16/PostGIS (live), web production build served by `vite preview`. Nothing published, nothing pushed to GitHub; all changes local.

**Final result: 128 browser/API checks — 124 PASS, 0 FAIL, 4 INFO** (nav listings), after fixes. The first sweep found **30 failures**; every one was fixed and re-verified. Backend tests **122/122**, Postgres adapter tests **7/7**, web build **pass**. Mobile was not touched (one shared contract bug was fixed server-side so the existing APK payload works — see bug 19).

Screenshots: `full-check/after-*.png` (role homes, Super Admin overview, Company Admin dashboard, Beta employees, forced password change, mobile nav). Machine-readable results: `full-check/results-phase1.json` (before fixes), `full-check/results-phase3.json` (after fixes).

---

## 1. What was checked

### Roles and pages (read-only sweep, all 12 routes × 4 roles)
For Super Admin, Company Admin, ASM and MR: wrong-password error, real login through the form, nav contents, every route visited directly by URL (allowed pages must load with no console errors and no 4xx/5xx API calls; forbidden routes must redirect away), logout, and protected page after logout. Plus the mobile hamburger menu at 390px width.

Final nav (aligned with route permissions during this check):
- **Super Admin:** Overview, Companies, Approvals, Audit Log, Settings
- **Company Admin:** Dashboard, Employees, Doctors & Clinics, Tour Plans, Attendance, Visits, Reports, Approvals, Audit Log, Settings
- **ASM:** Today, Employees, Doctors & Clinics, Tour Plans, Attendance, Visits, Approvals, Reports
- **MR:** Today, My Tour Plan, My Visits — every manager/admin URL redirects away, including direct navigation.

### Buttons and forms (mutation checks, verified to persist after reload)
- **Employees:** search filter + empty state, tabs, Request joiner (new), joiner Approve (credentials shown once) / Reject, Suspend with reason (new modal), Exit request submit.
- **Approvals:** all filter chips (Joiner, Device, Clinic pinning, Visit review, Leave, Exit), leave Approve/Reject, exit Approve/Reject, visit-review Reject (really rejects now), joiner Approve with credentials.
- **Doctors & Clinics:** tabs, Map pin panel, Add doctor (new), Add clinic (new), pinning queue.
- **Tour Plans:** MR selector, Copy from previous month, Add visit valid + invalid (end before start), Create plan (new), Submit/Approve paths present for managers only.
- **Attendance:** date/status filters, Apply, Export CSV download.
- **Reports:** all 4 report tabs, date range actually changing rows, Export CSV.
- **Visits:** status tabs, review drawer (manager: Approve/Keep flagged/Reject; MR: Close only).
- **Settings:** policy publish (radius 40→41), persistence after reload, invalid radius blocked, restore to 40 (SRS default), Super Admin company selector.
- **Super Admin:** Create company (new) with one-time admin credentials, Suspend/Reactivate company, real platform figures.
- **Login:** wrong password, empty submit, temp-password forced change, relogin with new password, logout.

### Two-company isolation ("alag alag company")
Beta Pharma was created **through the UI** by Super Admin; its admin logged in, changed the temp password, requested an ASM and an MR through the UI; Super Admin approved both from the Approvals queue (a brand-new company's admin cannot approve their own joiners — no self-approval — so the Super Admin bootstrap queue was added, bug 21). Beta admin/ASM/MR each logged in and saw only Beta data. Direct API probes with a Beta token against Nova records: employee read **403**, employee suspend **403**, doctors/clinics/tour-plans/visits lists **0 rows**, visits report **total 0**, audit log **only Beta-company rows**, companies list **only Beta**, Nova policy read **403**, Nova policy publish **403**. Nova users likewise saw no Beta data. Same-tab logout→relogin as the other company's admin shows the correct company in Settings (stale-cache bug fixed). Suspending Beta blocked its logins; reactivating restored them.

**Cleanup:** the dev database was reset to the clean Nova Pharma seed (`backend/scripts/reset-dev-db.sh --yes`) after the check; Beta Pharma and all test mutations are gone. Backend and web servers were stopped; PostgreSQL is left online.

---

## 2. Bugs found and fixed

### Broken buttons / dead ends
1. **Suspend employee always failed** — web sent no `reason`, backend requires it (400). Now a reason modal, reason sent and audited.
2. **Copy from November always 404'd** — web passed the employee ID, backend expects the plan ID. Fixed; label is now dynamic ("Copy from November" in December, etc.).
3. **Add visit always 400'd** — doctor→clinic link was looked up by a non-existent `doctor.clinicId`; the link lives on `clinic.doctorId`. Every doctor also showed clinic "—". Mapping fixed (clinic, assigned MR name, suggested visits by class).
4. **Joiner approve hid the credentials** — the one-time login ID + temp password were discarded by the web layer, so a new employee could never be told how to log in. Now shown once in a modal (Employees and Approvals).
5. **Exit flow was a dead end** — exit requests never appeared in any approval queue and there was no reject. Backend now returns `exitRequests` in approvals, `POST /employees/:id/exit-reject` added, Approvals Exit chip wired end to end.
6. **Visit-review Reject only kept the visit flagged.** Reject now rejects.
7. **No way to create a company** — and backend creation made an empty tenant nobody could log into. Create-company UI added; backend now creates the first Company Admin with a one-time temp password (48h, forced change), returned once to the Super Admin.
8. **No joiner-request creation UI** (backend existed). "Request joiner" modal added.
9. **No add-doctor / add-clinic UI** (backend existed). Both modals added with validation.
10. **No create-tour-plan UI** when a month had no plan. "Create plan" added.
11. **SCHEDULED employees had no Exit button.** Exit now offered for ACTIVE/SUSPENDED/SCHEDULED.
12. **"Extended duty" approvals chip** could never have items (no such flow). Removed.

### Wrong / fake data shown as real
13. **Super Admin overview** showed Platform users 0, blank admin/city, and invented figures (visits verified, p95 latency, "4 tenants", APNs expiry, seeded KPI bars) even in live mode. Now computed from real tenant data + live `/health` check; company list enriched server-side with real user counts and admin name/login.
14. **Dashboard was hardcoded seed data** — fixed date "Friday 11 December 2026", "Nova Pharma", "Good morning", 71% compliance (10 of 14), "3 MR territories", territory by hardcoded employee names, attendance for 2026-12-11, on-duty denominator double-counted (`totalMrs + 1`), MR saw "Team on duty 0/2" and a "Review flagged visits" button. All now real: Karachi today, real company, computed compliance, real territories, correct denominator, MR-appropriate labels. (On a day with no seed activity the dashboard honestly shows zeros.)
15. **Reports ignored the date range** — From/To were never sent. Now sent for every report kind; also fixed a backend bug where employees with approved leave outside the window produced all-zero rows, making every range look identical.
16. **Employees header** hardcoded "Nova Pharma · 6 of 50 seats". Now real company/seats. **Settings company profile** likewise hardcoded; now real. **Tour Plans / Attendance / Reports** hardcoded December 2026 dates; now dynamic current month/today (Karachi).
17. **Employees "Today" column** was always "Not started"; now computed from today's attendance + approved leave. **Late/early minutes were invented** (`1 min` from a boolean); now shown honestly as Yes/— (backend stores booleans only).
18. **Wrong-password error said "Your session has expired"** — the API client treated every 401 as session expiry, including login. Login now surfaces "Invalid login ID or password".

### Session / role / isolation bugs
19. **Forced password change was broken for every real client** — web and mobile send `{currentPassword}`, backend required `{oldPassword}`. Backend now accepts both (existing APK works without rebuild; a backend test now uses the web/mobile payload). After a change the server revokes refresh tokens, so the web now sends the user back to login with a clear message instead of dying silently 15 minutes later (same as mobile).
20. **Super Admin Settings 404'd** (`/companies//policies` — SA has no company). SA now picks a tenant from a selector and edits that company's policy/profile.
21. **New-company bootstrap dead end** — a lone Company Admin cannot approve their own joiner requests, and Super Admin had no queue. SA now sees pending joiner + exit requests across tenants in Approvals (device/clinic/visit/leave decisions stay company-scoped), with company name shown per item.
22. **MR pages fired `GET /devices` → 403 on every page** (console errors). Backend now allows MR but scopes to their own devices only.
23. **Stale company cache across logout/login** in the same tab could hit the previous company's policy endpoints. Session cache cleared on login/logout/expiry; verified by same-tab Nova→Beta relogin.
24. **Nav didn't match route permissions** (ASM had no Employees/Doctors nav though routes allowed them; GM/RSM/MD similar). Nav aligned. Super Admin could also open `/dashboard`, `/tour-plans`, `/visits` (company-scoped pages with no company); those routes now redirect SA to the platform overview.
25. **`getMe()` didn't fill `companyName`**, so the sidebar company could blank after reload. Fixed.

### Notes, not bugs
- External Google Fonts in `web/index.html` stalls/fails offline; the check blocked non-localhost requests. Consider self-hosting the font before production.
- Login rate limit (429 after many attempts/minute) fired during the automated check; the check now waits and retries. Real users see "Too many login attempts. Try again in a minute."
- Device-approval and clinic-pinning Approve/Reject buttons could not be exercised with real pending items: creating those requires a signed mobile device registration / GPS pin from the phone. The queues, empty states and decision endpoints are wired the same way as the verified joiner/leave/exit decisions, and backend tests cover the endpoints — but a real-phone pass is still needed (already pending from earlier phases).
- Demo mode behaviour was preserved throughout; no demo passwords or localStorage tokens were reintroduced (web build checked).

---

## 3. Test results

| Suite | Result |
|---|---|
| Browser/API full check (phase 3, after fixes) | **124 PASS, 0 FAIL, 4 INFO** of 128 |
| Backend `npm test` | **122/122 pass** (119 before + 3 new: company creation with admin, exit queue + reject, MR own-devices) |
| Backend `npm run test:pg` | **7/7 pass** (run against clean reset DB; it correctly failed against the mutated check DB, proving it reads live data) |
| Web `npm run build` (tsc + vite) | **pass** |
| Mobile | untouched — no APK rebuild needed |

Business rules unchanged: geofence 40m default (restored after the publish test), GPS accuracy max 30m, min visit 5 min, offline Provisional only, server-side verification, RLS tenant isolation, no self-approval, 1 user = 1 phone. Temp passwords are returned once to the approver/creator and never logged.

**Final state:** dev DB reset to clean Nova Pharma seed, backend + web servers stopped, PostgreSQL online, all changes local only — nothing published, nothing pushed to GitHub.
