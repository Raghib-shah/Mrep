import { useEffect, useState } from 'react';
import { getAttendance, karachiToday } from '../api/service';
import { downloadCsv, EmptyState, ErrorState, LoadingSkeleton, PageHeader, StatusChip } from '../components/ui';
import { toCsv } from '../api/service';
import type { AttendanceRecord } from '../types';

export default function Attendance(): JSX.Element {
  const [rows, setRows] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const today = karachiToday();
  const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(today);
  const [filter, setFilter] = useState('All');

  const load = async () => {
    setLoading(true); setError('');
    try { setRows(await getAttendance(from, to)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load attendance.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = filter === 'All' ? rows : rows.filter((r) => r.status === filter);
  const late = rows.filter((r) => r.status === 'Late').length;
  const absent = rows.filter((r) => r.status === 'Absent').length;

  return (
    <div>
      <PageHeader
        title="Attendance"
        sub="Check-in and check-out with GPS verification. Late arrival and early departure are computed from policy (duty 09:00–18:00, grace 30 min)."
        actions={<button type="button" className="btn btn-secondary" onClick={() => downloadCsv(`attendance-${from}-to-${to}.csv`, toCsv(rows.map((r) => ({ Employee: r.employeeName, Date: r.date, Start: r.startTime ?? '—', End: r.endTime ?? '—', Status: r.status, 'Late (min)': r.lateMinutes > 0 ? r.lateMinutes : r.lateMinutes < 0 ? 'Yes' : '—', 'Early (min)': r.earlyMinutes > 0 ? r.earlyMinutes : r.earlyMinutes < 0 ? 'Yes' : '—' }))))}>Export CSV</button>}
      />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="from">From</label><input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="to">To</label><input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="statusFilter">Status</label>
            <select id="statusFilter" value={filter} onChange={(e) => setFilter(e.target.value)}>
              {['All', 'Present', 'Late', 'Early departure', 'Absent', 'On leave', 'Auto-closed'].map((s) => <option key={s}>{s}</option>)}
            </select>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>Apply filters</button>
          <span style={{ fontSize: 13, color: 'var(--muted)', marginLeft: 'auto' }}>{rows.length} records · {late} late · {absent} absent in range</span>
        </div>
      </div>
      {loading ? <LoadingSkeleton /> : filtered.length === 0 ? (
        <EmptyState icon="◷" title="No attendance records" body="No records match this date range and filter. Try widening the range." />
      ) : (
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Employee</th><th>Start</th><th>End</th><th>Status</th><th>Late</th><th>Early</th><th>Location</th></tr></thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td>{r.date}</td>
                <td><span className="strong">{r.employeeName}</span></td>
                <td>{r.startTime ?? '—'}</td>
                <td>{r.endTime ?? '—'}</td>
                <td><StatusChip status={r.status} /></td>
                <td>{r.lateMinutes > 0 ? `${r.lateMinutes} min` : r.lateMinutes < 0 ? 'Yes' : '—'}</td>
                <td>{r.earlyMinutes > 0 ? `${r.earlyMinutes} min` : r.earlyMinutes < 0 ? 'Yes' : '—'}</td>
                <td>{r.location}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p style={{ fontSize: 12, color: 'var(--muted)', margin: '16px 0 0' }}>
          If an MR forgets End Day, the server closes the day automatically at the end of the window plus grace and marks it auto-closed.
        </p></div>
      )}
    </div>
  );
}
