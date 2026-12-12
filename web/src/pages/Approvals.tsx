import { useEffect, useState } from 'react';
import { decideApproval, getApprovals, type JoinerCredentials } from '../api/service';
import { EmptyState, ErrorState, LoadingSkeleton, Modal, PageHeader, StatusChip, Toast } from '../components/ui';
import type { ApprovalItem } from '../types';

export default function Approvals(): JSX.Element {
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [kindFilter, setKindFilter] = useState('All');
  const [credentials, setCredentials] = useState<JoinerCredentials | null>(null);

  const load = async () => {
    setLoading(true); setError('');
    try { setItems(await getApprovals()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load approvals.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const pending = items.filter((i) => i.status === 'PENDING');
  const filtered = kindFilter === 'All' ? items : items.filter((i) => i.kind === kindFilter);

  const decide = async (id: string, approve: boolean, title: string) => {
    try {
      const creds = await decideApproval(id, approve);
      if (creds) setCredentials(creds);
      setToast(approve ? `Approved — ${title}` : `Rejected — ${title}`);
      await load();
      setTimeout(() => setToast(''), 4000);
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };

  return (
    <div>
      <PageHeader title="Approvals queue" sub="Everything waiting for a manager or Head Office decision. You can never approve your own request, device or exit." />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {['All', 'Joiner', 'Device', 'Clinic pinning', 'Visit review', 'Leave', 'Exit'].map((k) => (
          <button key={k} type="button" className={`btn btn-sm ${kindFilter === k ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setKindFilter(k)}>{k}</button>
        ))}
        <span style={{ fontSize: 13, color: 'var(--muted)', marginLeft: 'auto', alignSelf: 'center' }}>{pending.length} pending</span>
      </div>
      {loading ? <LoadingSkeleton /> : filtered.length === 0 ? (
        <EmptyState icon="✓" title="Nothing waiting" body="Joiner, device, clinic-pinning, leave and exit requests will appear here when they are submitted." />
      ) : (
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>Type</th><th>Request</th><th>Requested by</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            {filtered.map((a) => (
              <tr key={a.id}>
                <td><span className="chip chip-blue">{a.kind}</span></td>
                <td><span className="strong">{a.title}</span><div className="meta">{a.detail}</div></td>
                <td>{a.requestedBy}<div className="meta">{a.requestedAt}</div></td>
                <td><StatusChip status={a.status} /></td>
                <td>
                  {a.status === 'PENDING' ? (
                    <div className="btn-row">
                      <button type="button" className="btn btn-teal btn-sm" onClick={() => void decide(a.id, true, a.title)}>Approve</button>
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => void decide(a.id, false, a.title)}>Reject</button>
                    </div>
                  ) : <span className="meta">Decided</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div></div>
      )}
      {credentials ? (
        <Modal title="New employee credentials — shown once" sub="Give these to the employee yourself. The temporary password works once, expires in 48 hours, and must be changed at first login. It is not shown again." onClose={() => setCredentials(null)}>
          <dl className="kv">
            <dt>Login ID</dt><dd><strong>{credentials.loginId}</strong></dd>
            <dt>Temporary password</dt><dd><strong>{credentials.tempPassword}</strong></dd>
          </dl>
          <div className="btn-row" style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => setCredentials(null)}>Done</button>
          </div>
        </Modal>
      ) : null}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
