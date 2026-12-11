# M-REP — Field-Sales Platform

**M-REP** is a multi-tenant B2B field-sales SaaS for pharmaceutical,
healthcare, FMCG and distribution companies. Its core promise: a manager
can trust that a visit really happened — at the right place and time,
by the right employee, on the right phone.

- **Super Admin web panel** — companies, plans, policies, platform audit
- **Company web dashboard** — Admin, MD/GM/RSM/ASM views, approvals, reports
- **Android + iOS app (Flutter)** — MR attendance, geofenced visits, DCR, offline-first
- **One central API (NestJS)** — the server makes every final verification,
  approval and permission decision. Clients collect signed evidence and display
  server verdicts. Tenant isolation is enforced by PostgreSQL Row Level Security.

Built from **M-REP Software Requirements Specification v1.0** (18 pages)
and the **Architecture & Tech Plan** (Flutter + React/TypeScript + NestJS +
PostgreSQL/PostGIS + Redis). See `docs/CONTRACT.md` (API + seed data contract)
and `docs/DESIGN.md` (shared design system).

> **Local build only.** Nothing here is published or deployed anywhere.
> No real credentials, no paid services, no real SMS/OTP calls.
> FCM/APNs, SMS/WhatsApp OTP, Maps, Play Integrity/App Attest and object
> storage are explicit `Stub*` provider interfaces, ready to be wired later.

## Quickstart (local, no Docker needed)

```bash
# 1. Backend API (http://localhost:3000/api/v1)
cd backend
npm install
npm test        # 32 tests, all passing
npm run dev     # seeds the demo company on startup (SEED_ON_START=true)

# 2. Web dashboard (http://localhost:5173)
cd ../web
npm install
npm run dev     # runs on seed/demo data if the API is not reachable

# 3. Mobile app (needs a Flutter machine)
cd ../mobile
flutter pub get
flutter run --dart-define=API_URL=http://localhost:3000/api/v1
```

With Docker (PostgreSQL + Redis + backend):

```bash
docker compose up
# Postgres on :5432, Redis on :6379, API on :3000
```

## Demo logins (demo only — force-change on first login in real use)

| Login ID | Password | Role |
|---|---|---|
| `super.admin` | `Super@123` | Super Admin |
| `admin.nova` | `Admin@123` | Company Admin — Nova Pharma |
| `asm.ahmed` | `Asm@123` | ASM — Karachi South |
| `mr.ali` | `Mr@123` | MR — Clifton/Defence |
| `mr.sara` | `Mr@123` | MR — Gulshan/North Nazimabad |
| `mr.bilal` | `Mr@123` | MR — Saddar/Korangi |

Demo company: **Nova Pharma (Pvt) Ltd**, Karachi (Asia/Karachi),
duty Mon–Sat 09:00–18:00, grace 30 min, geofence 40 m, max GPS accuracy
30 m, minimum visit 5 min. 6 doctors / 6 clinics, December 2026 tour
plans, 2 Verified + 1 Flagged historical visits.

## Project structure

```
m-rep/
├── backend/            NestJS API — auth, tenancy, policy, devices,
│   ├── src/            doctors, tour plans, attendance, visits,
│   │                   verification engine, sync, reports, audit
│   ├── migrations/     001_init.sql (Postgres+PostGIS schema)
│   │                   002_rls.sql (RLS tenant isolation + audit trigger)
│   └── test/           verification / policy / API suites (32 tests)
├── web/                React + TypeScript + Vite dashboard (12 pages)
├── mobile/             Flutter offline-first MR app (23 Dart files)
├── docs/               CONTRACT.md (API + seed contract), DESIGN.md
├── docker-compose.yml  Postgres + Redis + backend
├── README.md           this file
└── QUALITY.md          test report — what was verified, and what was not
```

## Trust rules (enforced server-side, never by the client)

- **1 user = 1 phone.** Hardware key pair; sensitive requests are signed
  and verified against the registered public key.
- **Geofence 40 m, accuracy ≤ 30 m, visit ≥ 5 min** (policy, not code).
- **Mock location / tamper ⇒ visit is never Verified** (Rejected).
- **Offline visits are Provisional only** — the same server engine judges
  them on sync. Retries are idempotent by client UUID (no duplicates).
- **Server time is final**; clock drift > 5 min flags the record.
- **No self-approval** — nobody approves their own request, device or exit.
- **History is never destroyed** — soft-delete/archive only.

## PostgreSQL status (read this)

Live PostgreSQL 16 + PostGIS is running locally (Step 1) and the backend
now uses it (Step 2): `src/store/pg-store.ts` (`PgStore`) persists the
full state to `mrep_dev` and loads it back on startup. The server uses
Postgres automatically when `DATABASE_URL` is set (built from
`../../.env.local` — see `backend/.env.example`); without it, it falls
back to the in-memory `Store`. `npm test` runs 39 tests: 32 in-memory
plus 7 live-Postgres adapter tests (`npm run test:pg`). RLS is enforced
per DB session (`SET LOCAL app.current_company_id`); Super Admin /
platform rows go through a separate privileged `mrep_platform`
connection. Reset the dev DB with `backend/scripts/reset-dev-db.sh --yes`.
See `STEP2-REPORT.md` for the adapter design, test results and limits.

## API

Versioned REST under `/api/v1`, uniform error shape
`{ "error": { "code", "message" } }`, Bearer access token (15 min) +
rotating refresh token (7 d). Full endpoint list: `docs/CONTRACT.md`.
Health check: `GET /api/v1/health`.

## What is NOT in v1.0 (per SRS)

Chemist/stockist visits, expense claims, sample stock, Urdu localisation,
payment gateway, doctor-facing app, clinic QR code, selfie liveness.
