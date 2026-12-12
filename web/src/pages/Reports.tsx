import { useEffect, useState } from 'react';
import { getReport, karachiToday, toCsv } from '../api/service';
import type { ReportRow } from '../api/service';
import { downloadCsv, EmptyState, ErrorState, LoadingSkeleton, PageHeader } from '../components/ui';

type Kind = 'attendance' | 'plan-compliance' | 'visits' | 'flagged';
const KINDS: { id: Kind; label: string; desc: string }[] = [
  { id: 'attendance', label: 'Attendance', desc: 'Daily check-in / check-out, late and early minutes per employee.' },
  { id: 'plan-compliance', label: 'Plan compliance', desc: 'Planned vs completed vs missed visits per MR and per team.' },
  { id: 'visits', label: 'Visits', desc: 'All visits with doctor, clinic, duration, status and planned flag.' },
  { id: 'flagged', label: 'Flagged visits', desc: 'Visits the verification engine flagged, with reasons and evidence.' },
];

export default function Reports(): JSX.Element {
  const [kind, setKind] = useState<Kind>('attendance');
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [from, setFrom] = useState(`${karachiToday().slice(0, 7)}-01`);
  const [to, setTo] = useState(karachiToday());

  const load = async (k: Kind) => {
    setLoading(true); setError('');
    try { setRows(await getReport(k, from, to)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load the report.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(kind); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = KINDS.find((k) => k.id === kind) ?? KINDS[0];
  const keys = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div>
      <PageHeader
        title="Reports"
        sub="Every report is limited to your scope. Exports are permission-gated and recorded in the audit log."
        actions={<button type="button" className="btn btn-primary" disabled={rows.length === 0} onClick={() => downloadCsv(`mrep-${kind}-${from}-to-${to}.csv`, toCsv(rows))}>Export CSV</button>}
      />
      {error ? <ErrorState message={error} onRetry={() => void load(kind)} /> : null}
      <div className="tabs" role="tablist">
        {KINDS.map((k) => (
          <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} className={`tab${kind === k.id ? ' active' : ''}`} onClick={() => setKind(k.id)}>{k.label}</button>
        ))}
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="rfrom">From</label><input id="rfrom" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="rto">To</label><input id="rto" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <button type="button" className="btn btn-primary" onClick={() => void load(kind)}>Run report</button>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>{active.desc}</span>
        </div>
      </div>
      {loading ? <LoadingSkeleton /> : rows.length === 0 ? (
        <EmptyState icon="▭" title="No rows for this report" body="Try a different date range — records appear here once MRs sync their days." />
      ) : (
        <div className="card">
          <p style={{ fontSize: 13, color: 'var(--muted)', margin: '0 0 12px' }}>{rows.length} rows · {from} to {to} · {active.label}</p>
          <div className="table-wrap"><table>
            <thead><tr>{keys.map((k) => <th key={k}>{k}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>{keys.map((k) => <td key={k}>{String(r[k])}</td>)}</tr>
              ))}
            </tbody>
          </table></div>
        </div>
      )}
    </div>
  );
}
