# M-REP — Design System

Shared by React web and Flutter mobile. Same tokens, same language.

## Tokens
| Token | Value |
|---|---|
| Primary navy | `#0F2A44` |
| Primary blue | `#1D4ED8` |
| Accent teal | `#0D9488` |
| Success | `#059669` |
| Warning | `#D97706` |
| Danger | `#DC2626` |
| Info | `#0284C7` |
| Background | `#F6F8FB` |
| Surface | `#FFFFFF` |
| Border | `#E2E8F0` |
| Text | `#0F172A` |
| Muted text | `#64748B` |
| Radius card | 16px |
| Radius input/button | 12px |
| Shadow card | `0 1px 3px rgba(15,42,68,.08), 0 4px 16px rgba(15,42,68,.06)` |

## Typography
- Display / page title: 24px, 700, navy, tight.
- Section title: 18px, 700. Card title: 16px, 600. Body: 14px, 400/500.
- Small / meta: 12px, 500, muted. Numbers / KPIs: 28px, 700.
- Font: Inter. Letter-spacing: headings -0.02em.

## Components
- **Top bar / app bar:** white, 64px, navy wordmark "M-REP" + teal dot, role chip, user avatar (initials), sync status.
- **Sidebar (web):** navy `#0F2A44`, white text, icons + labels, active item teal left bar + lighter navy background. Sections: Overview, Companies, Employees, Doctors & Clinics, Tour Plans, Attendance, Visits, Reports, Approvals, Audit Log, Settings.
- **KPI cards:** white, 16px radius, label (12px muted, uppercase), big value, small delta line, thin teal/blue accent bar on top for the hero card.
- **Tables:** header row 12px uppercase muted, row 14px, zebra-free, hover `#F8FAFC`, status chips pill-shaped.
- **Status chips:** pill, 12px/600, tinted background (e.g. Verified: `#D1FAE5` bg + `#065F46` text).
- **Buttons:** Primary navy bg, white text, 12px radius, 40px height; Secondary white bg + border; Danger red; Disabled 50% opacity.
- **Forms:** labels 13px/600 above inputs, inputs 44px, border `#E2E8F0`, focus ring blue, helper text 12px muted, inline error red.
- **Mobile:** bottom nav (Today, Plan, Doctors, More), large touch targets (min 48px), cards with 16px radius, same chips and colours, Start Day / Start Visit as large primary buttons, visit timer prominent.

## Screens required
- Web: Login, Super Admin Overview (companies, users, health), Company Dashboard,
  Employees (+ joiner request flow), Doctors & Clinics (+ pinning approval),
  Tour Plans (month grid), Attendance, Visits (+ flagged review), Reports,
  Approvals queue, Audit Log, Settings/Policy.
- Mobile: Login (+ forced password change), Today (visits, attendance, pending DCRs),
  Start Day / End Day, Visit flow (start -> timer -> DCR -> end), Doctors,
  Tour Plan, Sync status, Profile/Device, Integrity-block screen.

## States (every screen)
Loading skeleton, empty state (icon + one-line explanation + action),
error state (message + retry), success toast. Never a blank page.
