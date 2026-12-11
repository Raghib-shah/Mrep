import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { getAttendance, getDashboardToday, getTourPlans, getVisits } from '../api/service';
import { ErrorState, KpiCard, LoadingSkeleton, PageHeader, StatusChip } from '../components/ui';
import { MrNotice } from '../components/Layout';
import type { AttendanceRecord, DashboardToday, TourPlan, Visit } from '../types';

export default function Dashboard(): JSX.Element {
  const { user } = useAuth();
  const [today, setToday] = useState<DashboardToday | null>(null);
  const [plans, setPlans] = useState<TourPlan[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [t, p, v, a] = await Promise.all([
        getDashboardToday(),
        getTourPlans('2026-12', user?.role === 'MR' ? user.id : undefined),
        getVisits(),
        getAttendance('2026-12-11', '2026-12-11'),
      ]);
      setToday(t); setPlans(p); setVisits(v); setAttendance(a);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the dashboard.'); }
    finally { setLoading(false); }
  };

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const flagged = visits.filter((v) => v.status === 'Flagged');
  const todaysEntries = plans.flatMap((p) => p.entries.filter((e) => e.date === '2026-12-11').map((e) => ({ ...e, employeeName: p.employeeName })));
  const isMr = user?.role === 'MR';

  return (
    <div>
      <PageHeader
        title={isMr ? `Today — ${user?.name ?? ''}` : `Good morning, ${user?.name?.split(' ')[0] ?? ''}`}
        sub={isMr ? 'Friday 11 December 2026 · Duty window 09:00–18:00 (Asia/Karachi)' : 'Nova Pharma (Pvt) Ltd · Friday 11 December 2026 · Duty window 09:00–18:00 (Asia/Karachi)'}
        actions={<Link className="btn btn-primary" to="/visits">Review flagged visits</Link>}
      />
      {isMr ? <MrNotice /> : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading || !today ? <LoadingSkeleton rows={4} /> : (
        <>
          <div className="grid kpi" style={{ marginBottom: 16 }}>
            <KpiCard hero label="Team on duty today" value={`${today.onDuty} / ${today.totalMrs + 1}`} delta={<><b>{today.attendanceRate}%</b> attendance rate</>} />
            <KpiCard label="Visits planned today" value={String(today.visitsPlannedToday)} delta="Across 3 MR territories" />
            <KpiCard label="Visits completed" value={String(today.visitsCompletedToday)} delta={<><b>{flagged.length} flagged</b> — needs review</>} />
            <KpiCard label="Plan compliance (Dec)" value="71%" delta="10 of 14 planned visits done" />
          </div>

          <div className="grid two" style={{ marginBottom: 16 }}>
            <div className="card">
              <h3>Today&apos;s team status</h3>
              <p className="sub">Who has started the day, and where they are.</p>
              <table>
                <thead><tr><th>Employee</th><th>Territory</th><th>Start</th><th>Status</th></tr></thead>
                <tbody>
                  {attendance.map((a) => (
                    <tr key={a.id}>
                      <td><span className="strong">{a.employeeName}</span><div className="meta">{a.location}</div></td>
                      <td>{a.employeeName === 'Ali Khan' ? 'Clifton / Defence' : a.employeeName === 'Sara Malik' ? 'Gulshan / N. Nazimabad' : a.employeeName === 'Bilal Hussain' ? 'Saddar / Korangi' : 'Karachi South'}</td>
                      <td>{a.startTime ?? '—'}</td>
                      <td><StatusChip status={a.status === 'Present' ? 'On duty' : a.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h3>Today&apos;s planned visits</h3>
              <p className="sub">From the approved December tour plans.</p>
              {todaysEntries.length === 0 ? (
                <p style={{ color: 'var(--muted)' }}>No visits planned for today.</p>
              ) : (
                <table>
                  <thead><tr><th>Time</th><th>Doctor</th><th>MR</th><th>Status</th></tr></thead>
                  <tbody>
                    {todaysEntries.map((e) => (
                      <tr key={e.id}>
                        <td>{e.startTime}–{e.endTime}</td>
                        <td><span className="strong">{e.doctorName}</span><div className="meta">{e.clinicName}</div></td>
                        <td>{e.employeeName}</td>
                        <td><StatusChip status={e.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div style={{ marginTop: 16 }}><Link className="btn btn-secondary btn-sm" to="/tour-plans">Open tour plans</Link></div>
            </div>
          </div>

          <div className="card">
            <h3>Flagged visits — needs your review</h3>
            <p className="sub">The verification engine flagged these records. A flagged visit is never auto-verified; a manager decides.</p>
            {flagged.length === 0 ? (
              <p style={{ color: 'var(--muted)' }}>No flagged visits. All recent visits passed every check.</p>
            ) : (
              <table>
                <thead><tr><th>Date</th><th>MR</th><th>Doctor</th><th>Distance / accuracy</th><th>Reasons</th><th /></tr></thead>
                <tbody>
                  {flagged.map((v) => (
                    <tr key={v.id}>
                      <td>{v.date}</td>
                      <td>{v.employeeName}</td>
                      <td><span className="strong">{v.doctorName}</span><div className="meta">{v.clinicName}</div></td>
                      <td>{v.distanceM} m / {v.accuracyM} m</td>
                      <td style={{ maxWidth: 320 }}>{v.reasons[0]}</td>
                      <td><Link className="btn btn-secondary btn-sm" to={`/visits?review=${v.id}`}>Review</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
