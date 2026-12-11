# M-REP Web Dashboard

React 18 + TypeScript (strict) + Vite. One app serves the Super Admin panel and the
company dashboard; navigation and routes follow the signed-in user's role
(see `src/components/Layout.tsx` and the route guards in `src/App.tsx`).

Design system: hand-built from `../docs/DESIGN.md` — navy `#0F2A44` sidebar, teal
accent, Inter, 16px cards, status chips. No heavy UI framework, no Tailwind.

## Run

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # tsc -b && vite build  (typecheck + production bundle)
npm run preview  # serve the production build
```

API base URL: `VITE_API_URL` (default `http://localhost:3000/api/v1`, see `.env.example`).
The typed client is `src/api/client.ts` (Bearer auth, 15-min access + rotating refresh,
error shape `{ error: { code, message } }` per `../docs/CONTRACT.md`).

## Demo mode

When the API is unreachable the app still runs end-to-end on the seed data from
`../docs/CONTRACT.md` (Nova Pharma, same users/doctors/clinics/plans, 2 Verified +
1 Flagged historical visits) in `src/api/demoData.ts`, and the UI shows a
**"Demo data — API not connected"** banner. Approvals, suspensions, visit reviews
and policy publishing mutate the in-memory demo store, so flows work fully.
Real data replaces demo data automatically when the backend responds
(health probe on load; network errors on any call flip back to demo).

Demo logins (shown on the login page): `super.admin / Super@123`,
`admin.nova / Admin@123`, `asm.ahmed / Asm@123`, `mr.ali / Mr@123`.
`mr.sara / Temp@123` demonstrates the forced-password-change flow for a first login.

## Screens

- Login (incl. forced password change) — `src/pages/Login.tsx`
- Super Admin Overview: companies table, platform KPIs, system health
- Company Dashboard: KPIs, today team status, today's plan, flagged visits
- Employees: table + joiner approve/reject + device approvals + suspend + exit flow
- Doctors & Clinics: tables + pinning approval queue + pin/geofence map placeholder
- Tour Plans: December 2026 month calendar grid per MR, add visit, copy previous, submit/approve
- Attendance: filters, late/early badges, CSV export
- Visits: table + flagged review drawer (reasons, evidence, DCR, approve/keep flagged/reject)
- Reports: attendance / plan compliance / visits / flagged, filters + CSV export
- Approvals queue (joiner, device, clinic pinning, exit, extended duty)
- Audit Log (append-only, searchable)
- Settings / Policy: versioned policy editor with CONTRACT.md defaults + history

Every screen has loading skeleton, empty state and error state with retry.
MR role sees a read-only notice pointing to the mobile app.
