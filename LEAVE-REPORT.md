# M-REP — Leave (Paid Leave + Weather Leave) Report

Date: 2026-12-12. User asked: "paid leave wether leave wala option bhi dalna hai".
Design (proposed, not corrected): employee applies choosing the type
(Paid Leave or Weather Leave), date(s) and reason; manager (ASM)
approves/rejects; on an approved leave day attendance is not marked
absent and planned visits are not counted as missed; leave shows
clearly in the tour plan / today view.

**Nothing was pushed to GitHub and nothing was published.** All code
changes and the rebuilt debug APK are local only.

Note: the original SRS/MVP put full leave in Phase 2. This is the
slice the user asked for now: Paid + Weather only. **Leave balance /
accrual / entitlement limits are deliberately NOT implemented** — a
manager's approval is the only gate. Half-day leave, sick leave and
leave encashment are also out of this slice.

## How it works

### Employee
- Mobile: **More → Paid Leave / Weather Leave** opens the Leave
  screen: type selector (Paid/Weather), From/To date pickers, reason,
  "Send to manager". Own requests list below with status chips
  (Pending/Approved/Rejected/Cancelled); a pending request can be
  cancelled. Manager's rejection reason is shown.
- Offline: the application is saved to the signed, encrypted outbox
  FIRST (kind `leave_request`, payload signed as `leave.request` with
  the device key) and replays on sync through `POST /leave-requests`
  with the exact signed payload. The server verifies the signature
  when present and dedupes on `clientId`, so a retry never creates a
  duplicate and a tampered queued payload is rejected. Outbox
  signing/encryption was not weakened.
- Today view: an approved leave covering today shows an
  "On Paid/Weather Leave today" banner; today's planned visits show
  an "On leave" chip instead of Planned.
- Tour plan: leave days get an "Approved leave this day" banner and
  entries on those days show "On leave".

### Manager (ASM and above)
- Mobile Leave screen shows "Team leave waiting for you" with
  Approve / Reject (reject asks for a reason shown to the employee).
- Web: leave requests appear in the existing **Approvals** queue
  (kind "Leave", filter chip included) with approve/reject.
- **No self-approval** (existing ROL-3 rule): an ASM's own leave must
  be decided by the next manager up or Company Admin.
- Notifications reuse the existing mechanism: managers are notified
  on apply; the employee is notified on approve/reject. Audit log
  entries: `LEAVE_REQUESTED / LEAVE_APPROVED / LEAVE_REJECTED /
  LEAVE_CANCELLED`.

### Effects of approved leave (server-side, authoritative)
- `GET /attendance/today` returns `status: ON_LEAVE` + `onLeave`,
  `leaveType`, dates — never absent/NOT_STARTED on a leave day.
- `GET /dashboard/today` returns `employeesOnLeave`, `onLeaveToday[]`,
  and `plannedToday` excludes planned visits of employees on leave
  (`plannedOnLeave` reported separately).
- `GET /reports/attendance` returns `totalLeaveDays` and per-employee
  `leaveDays` (clamped to the report window).
- `GET /reports/plan-compliance` excludes leave-day entries from
  `missed` and from the compliance denominator; rows carry
  `plannedOnLeave` and `leaveDays`.
- `GET /dashboard/team-performance` rows carry `leaveDays`.
- `GET /tour-plans/:id/entries` annotates each entry with
  `onLeave` / `leaveType`.

### Validation & scope
- Type must be `PAID` or `WEATHER`; dates `yyyy-MM-dd`,
  `endDate >= startDate`, max 60 days per request, start not more
  than 31 days in the past (Weather Leave is often same-day/retro by
  a few days), reason required.
- Overlapping **approved** leave is rejected at apply time (409) and
  re-checked at approve time.
- Tenant isolation: `company_id` on the table + RLS
  `tenant_isolation` policy (migration 005, same pattern as 002);
  application checks (same-company + can-see-employee scope) remain
  the first line. Cross-tenant decide is 403; MRs cannot approve.

### API
- `POST /leave-requests` — apply (signed payload accepted/verified)
- `GET /leave-requests/mine` — own requests (manager may pass
  `?employeeId=` for a team member)
- `GET /leave-requests/team` — manager queue (default PENDING)
- `POST /leave-requests/:id/cancel` — applicant cancels own pending
- `POST /leave-requests/:id/approve` / `:id/reject {reason}` — manager
- `GET /leave-requests/on-leave?date=` — who is on leave (scoped)
- `GET /dashboard/approvals` now also returns `leaveRequests`

## Demo mode (test on the phone without a backend)
The demo leave store is shared across demo persona switches (a fresh
DemoApiClient per login, like a real server), seeded with a pending
Paid leave for Sara Malik and an approved Weather leave for Bilal
Hussain.

Test flow for Raghib:
1. Install the new debug APK, log in as **mr.ali** (demo).
2. **More → Paid Leave / Weather Leave** → pick Paid or Weather,
   dates, reason → **Send to manager**. It appears under
   "My leave requests" as Pending.
3. Log out, log in as **asm.ahmed** → More → Leave → the request is
   under "Team leave waiting for you" (Sara's seeded one too) →
   **Approve**.
4. Log back in as **mr.ali** → the request shows **Approved**. If
   the leave covers today, the Today tab shows the on-leave banner.
5. Self-approval check: apply as asm.ahmed, try to approve it
   yourself — blocked; log in as **admin.nova** to approve it.

## Files changed (local only)
- Backend: new `src/leave/leave.controller.ts`, new
  `src/common/leave.ts`, `src/store/types.ts`, `src/store/store.ts`,
  `src/store/pg-store.ts` (leave_requests table def),
  `src/app.module.ts`, `src/dashboard/dashboard.controller.ts`,
  `src/reports/reports.controller.ts`,
  `src/tour-plans/tour-plans.controller.ts`,
  `src/attendance/attendance.controller.ts`,
  new `migrations/005_leave_requests.sql`,
  `scripts/reset-dev-db.sh` (applies 005),
  new `test/leave.spec.ts`, `test/postgres.spec.ts` (leave round-trip
  + RLS assertions).
- Mobile: new `lib/screens/leave_screen.dart`,
  `lib/models/models.dart` (LeaveRequest + plan-entry leave flags),
  `lib/services/api_client.dart`, `lib/services/demo_api.dart`
  (shared demo leave store), `lib/services/sync_service.dart`
  (leave replay), `lib/services/payload_signing.dart`
  (`leave.request` kind), `lib/state/app_state.dart`,
  `lib/screens/home_today.dart`, `lib/screens/tour_plan_screen.dart`,
  `lib/screens/more_screen.dart`, new `test/leave_test.dart`,
  test fakes in `test/core_test.dart` / `test/security_session_test.dart`.
- Web: `src/types.ts` ('Leave' approval kind),
  `src/api/service.ts` (map + decide routing),
  `src/api/demoData.ts` (2 demo leave approvals),
  `src/pages/Approvals.tsx` (Leave filter chip).

Migration 005 was also applied to the live local `mrep_dev`
database (idempotent) with grants for `mrep_app`/`mrep_platform`.

## Tests — all green
- Backend: build PASS, `npm test` **119/119** (8 suites; was 110,
  +9 leave e2e: apply/approve, overlap, validation, reject,
  cancel, no self-approval, MR/cross-tenant blocked, signed offline
  replay + tamper rejection, leave-day not absent/missed).
- `npm run test:pg` **7/7** (now incl. leave round-trip through
  Postgres + RLS tenant isolation on `leave_requests`).
- Mobile: `flutter analyze --no-fatal-infos` **0 errors, 0 warnings**,
  31 info (30 pre-existing + the same material-deprecation notice
  every screen carries). `flutter test` **92/92** non-live (was 87,
  +5 leave) and the live-API test **1/1** against the locally
  started backend. A live HTTP smoke against Postgres also passed:
  apply Weather leave → ASM approves → on-leave lists the employee.
- Web: `npm run build` PASS (53 modules).

## Rebuilt debug APK
- Path: `mobile/build/app/outputs/flutter-apk/app-debug.apk`
- Size: **224,544,684 bytes** (~214.1 MiB)
- SHA-1: `b3241bf4fc3b766674c16c50e560741340fd6419` (matches
  `app-debug.apk.sha1`)
- Package `com.example.mrep_mobile` v1.0.0, location permissions
  present (aapt2-verified). Local file only — NOT published, NOT
  committed to GitHub. Demo mode ON in this debug build.

## Deliberately left out / residual
- No leave balance/accrual/entitlement, half-days, sick leave, or
  payroll impact — manager approval is the only gate.
- Weather Leave has no weather-data verification; it is a leave type
  the manager judges, exactly like Paid Leave.
- Web-originated applications carry no device signature (no device
  key on web); they rely on auth + manager approval. Mobile
  applications are device-signed and verified server-side.
- Not verified on a real phone (no device/KVM emulator in this VM);
  demo flow above is the phone test.
- Clean state: backend and local proxy stopped; ports 3000/8899 free.
