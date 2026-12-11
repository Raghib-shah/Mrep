import { useEffect, useState } from 'react';
import { getAuditLogs } from '../api/service';
import { EmptyState, ErrorState, LoadingSkeleton, PageHeader } from '../components/ui';
import type { AuditEntry } from '../types';

export default function AuditLog(): JSX.Element {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try { setEntries(await getAuditLogs()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load the audit log.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const filtered = entries.filter((e) =>
    `${e.actor} ${e.action} ${e.entity} ${e.detail}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div>
      <PageHeader title="Audit Log" sub="Append-only record of every sensitive action — who did what, when, and the old and new values. Never edited or deleted." />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="card" style={{ marginBottom: 16 }}>
        <input aria-label="Search audit log" placeholder="Search actor, action or entity…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ height: 40, padding: '0 12px', border: '1px solid var(--border)', borderRadius: 12, width: '100%', maxWidth: 420 }} />
      </div>
      {loading ? <LoadingSkeleton /> : filtered.length === 0 ? (
        <EmptyState icon="≡" title="No audit entries match" body="Try a different search — or check back after the next audited action." />
      ) : (
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Detail</th><th>Change</th></tr></thead>
          <tbody>
            {filtered.map((e) => (
              <tr key={e.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{e.at}</td>
                <td><span className="strong">{e.actor}</span><div className="meta">{e.actorRole}</div></td>
                <td>{e.action}</td>
                <td>{e.entity}</td>
                <td style={{ maxWidth: 360 }}>{e.detail}</td>
                <td>{e.oldValue || e.newValue ? <span className="meta">{e.oldValue ?? '—'} → {e.newValue ?? '—'}</span> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></div></div>
      )}
    </div>
  );
}
