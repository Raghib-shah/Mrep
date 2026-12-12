import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getVisits, reviewVisit } from '../api/service';
import { useAuth } from '../auth/AuthContext';
import { Drawer, EmptyState, ErrorState, LoadingSkeleton, PageHeader, StatusChip, Toast } from '../components/ui';
import type { Visit } from '../types';

const MANAGER_ROLES = ['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'];

export default function Visits(): JSX.Element {
  const { user } = useAuth();
  // SECURITY-AUDIT fix: the Approve/Reject buttons were shown to every
  // role, so an MR could approve their own flagged visit from the UI.
  // The backend also enforces this (role guard + no self-approval), but
  // the buttons must not be offered to non-managers in the first place.
  const isManager = !!user && MANAGER_ROLES.includes(user.role);
  const [searchParams, setSearchParams] = useSearchParams();
  const [visits, setVisits] = useState<Visit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [selected, setSelected] = useState<Visit | null>(null);
  const [note, setNote] = useState('');
  const [toast, setToast] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    // SECURITY-AUDIT fix: MRs only ever see their own visits, even in the
    // UI request (the backend enforces this too, but don't ask for
    // everyone's data in the first place).
    try { setVisits(await getVisits(undefined, user?.role === 'MR' ? user.id : undefined)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load visits.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  // Deep-link from the dashboard: /visits?review=<id>
  useEffect(() => {
    const id = searchParams.get('review');
    if (id && visits.length > 0) {
      const v = visits.find((x) => x.id === id);
      if (v) setSelected(v);
    }
  }, [searchParams, visits]);

  const closeDrawer = () => { setSelected(null); setNote(''); setSearchParams({}); };
  const filtered = statusFilter === 'All' ? visits : visits.filter((v) => v.status === statusFilter);
  const flaggedCount = visits.filter((v) => v.status === 'Flagged').length;
  const verifiedCount = visits.filter((v) => v.status === 'Verified').length;

  const decide = async (decision: 'approve' | 'flag' | 'reject') => {
    if (!selected) return;
    try {
      await reviewVisit(selected.id, decision, note || undefined);
      setToast(decision === 'approve' ? 'Visit approved — marked Verified.' : decision === 'flag' ? 'Visit kept flagged for further review.' : 'Visit rejected. The MR is notified.');
      closeDrawer();
      await load();
      setTimeout(() => setToast(''), 4000);
    } catch (e) { setError(e instanceof Error ? e.message : 'Review failed.'); }
  };

  const reviewForm = (e: FormEvent) => { e.preventDefault(); void decide('approve'); };

  return (
    <div>
      <PageHeader
        title="Visits & Daily Call Reports"
        sub="Every visit judged by the server verification engine — geofence 40 m, GPS accuracy 30 m, minimum 5 minutes, device approved and attested. Flagged visits need a manager decision."
        actions={<span style={{ fontSize: 13, color: 'var(--muted)' }}>{verifiedCount} Verified · {flaggedCount} Flagged · {visits.length} total</span>}
      />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="tabs" role="tablist">
        {['All', 'Verified', 'Flagged', 'Provisional', 'Rejected'].map((s) => (
          <button key={s} type="button" role="tab" aria-selected={statusFilter === s} className={`tab${statusFilter === s ? ' active' : ''}`} onClick={() => setStatusFilter(s)}>
            {s}{s === 'Flagged' && flaggedCount > 0 ? ` (${flaggedCount})` : ''}
          </button>
        ))}
      </div>
      {loading ? <LoadingSkeleton /> : filtered.length === 0 ? (
        <EmptyState icon="✓" title={`No ${statusFilter === 'All' ? '' : statusFilter.toLowerCase() + ' '}visits`} body="Visits appear here once MRs complete them in the mobile app — live or synced offline." />
      ) : (
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>MR</th><th>Doctor</th><th>Time</th><th>Duration</th><th>Distance / accuracy</th><th>Status</th><th /></tr></thead>
          <tbody>
            {filtered.map((v) => (
              <tr key={v.id}>
                <td>{v.date}</td>
                <td>{v.employeeName}</td>
                <td><span className="strong">{v.doctorName}</span><div className="meta">{v.clinicName}{v.planned ? '' : ' · unplanned'}</div></td>
                <td>{v.startTime}{v.endTime ? `–${v.endTime}` : ''}</td>
                <td>{v.durationMinutes ?? '—'} min</td>
                <td>{v.distanceM ?? '—'} m / {v.accuracyM ?? '—'} m</td>
                <td><StatusChip status={v.status} /></td>
                <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelected(v)}>Review</button></td>
              </tr>
            ))}
          </tbody>
        </table></div></div>
      )}

      {selected ? (
        <Drawer title={`Visit review — ${selected.doctorName}`} sub={`${selected.employeeName} · ${selected.date} ${selected.startTime}${selected.endTime ? `–${selected.endTime}` : ''} · ${selected.clinicName}`} onClose={closeDrawer}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
            <StatusChip status={selected.status} />
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>Policy {selected.policyVersion} · {selected.planned ? 'Planned visit' : 'Unplanned visit (reason required)'}</span>
          </div>
          <dl className="kv">
            <dt>Distance from pin</dt><dd>{selected.distanceM} m (limit 40 m)</dd>
            <dt>GPS accuracy</dt><dd>{selected.accuracyM} m (limit 30 m)</dd>
            <dt>Duration</dt><dd>{selected.durationMinutes} min (minimum 5 min)</dd>
            <dt>Server time</dt><dd>{selected.serverTime}</dd>
            <dt>Device time</dt><dd>{selected.deviceTime}</dd>
          </dl>
          <h3 style={{ fontSize: 15, margin: '16px 0 8px' }}>Verification evidence</h3>
          <div style={{ fontSize: 13, marginBottom: 4 }}>Distance within geofence — {selected.distanceM !== null && selected.distanceM <= 40 ? 'pass' : 'fail'}</div>
          <div className="evidence-bar"><div style={{ width: `${selected.distanceM !== null ? Math.min(100, (selected.distanceM / 40) * 100) : 0}%`, background: selected.distanceM !== null && selected.distanceM <= 40 ? 'var(--teal)' : 'var(--danger)' }} /></div>
          <div style={{ fontSize: 13, margin: '12px 0 4px' }}>GPS accuracy — {selected.accuracyM !== null && selected.accuracyM <= 30 ? 'pass' : 'fail'}</div>
          <div className="evidence-bar"><div style={{ width: `${selected.accuracyM !== null ? Math.min(100, (selected.accuracyM / 30) * 100) : 0}%`, background: selected.accuracyM !== null && selected.accuracyM <= 30 ? 'var(--teal)' : 'var(--danger)' }} /></div>
          {selected.reasons.length > 0 ? (
            <>
              <h3 style={{ fontSize: 15, margin: '20px 0 8px' }}>Flag reasons</h3>
              <ul className="reason-list">{selected.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
            </>
          ) : <p style={{ color: 'var(--success)', fontWeight: 600, marginTop: 16 }}>All checks passed — no flag reasons.</p>}
          <h3 style={{ fontSize: 15, margin: '20px 0 8px' }}>Daily Call Report (DCR)</h3>
          <p style={{ fontSize: 14, margin: '0 0 8px' }}>{selected.dcrSummary}</p>
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: 0 }}>Products discussed: {selected.productsDiscussed.join(', ')}</p>
          <form onSubmit={reviewForm} style={{ marginTop: 24 }}>
            <div className="field">
              <label htmlFor="reviewNote">Manager note (recorded in the audit log)</label>
              <textarea id="reviewNote" rows={3} placeholder="Optional — e.g. called the clinic, confirmed the visit." value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            {isManager ? (
              <div className="btn-row">
                <button type="button" className="btn btn-teal" onClick={() => void decide('approve')}>Approve (Verified)</button>
                <button type="button" className="btn btn-secondary" onClick={() => void decide('flag')}>Keep flagged</button>
                <button type="button" className="btn btn-danger" onClick={() => void decide('reject')}>Reject</button>
              </div>
            ) : (
              <p style={{ fontSize: 13, color: 'var(--muted)' }}>Only a manager can approve, flag or reject a visit. Your manager has been notified.</p>
            )}
            <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>
              A visit with mock location active can never become Verified. Raw GPS readings, computed distance,
              accuracy and policy version are stored with this record for later audit.
            </p>
          </form>
        </Drawer>
      ) : null}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
