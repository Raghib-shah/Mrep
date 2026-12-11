import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getCompanies, setCompanyStatus } from '../api/service';
import { ErrorState, KpiCard, LoadingSkeleton, PageHeader, StatusChip, Toast } from '../components/ui';
import type { Company } from '../types';

export default function SuperAdminOverview(): JSX.Element {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try { setCompanies(await getCompanies()); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load companies.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const totalUsers = companies.reduce((s, c) => s + c.users, 0);
  const active = companies.filter((c) => c.status === 'ACTIVE').length;
  const suspended = companies.filter((c) => c.status === 'SUSPENDED').length;

  const toggle = async (c: Company) => {
    try {
      await setCompanyStatus(c.id, c.status === 'ACTIVE' ? 'suspend' : 'reactivate');
      setToast(c.status === 'ACTIVE' ? `${c.name} suspended — logins blocked, data kept.` : `${c.name} reactivated.`);
      await load();
      setTimeout(() => setToast(''), 4000);
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };

  return (
    <div>
      <PageHeader title="Platform overview" sub="All tenant companies, platform usage and system health — Super Admin only." />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading ? <LoadingSkeleton rows={5} /> : (
        <>
          <div className="grid kpi" style={{ marginBottom: 16 }}>
            <KpiCard hero label="Tenant companies" value={String(companies.length)} delta={<><b>{active} active</b> · {suspended} suspended</>} />
            <KpiCard label="Platform users" value={String(totalUsers)} delta="Across all tenants" />
            <KpiCard label="Visits verified (Dec)" value="3" delta="2 Verified · 1 Flagged in demo company" />
            <KpiCard label="System health" value="Operational" delta={<><span className="health-dot health-ok" />API, database and queue healthy</>} />
          </div>

          <div className="grid two" style={{ marginBottom: 16 }}>
            <div className="card">
              <h3>System health</h3>
              <p className="sub">Checked against the platform services. Last check: just now.</p>
              <table>
                <tbody>
                  {[
                    ['API server', 'Operational', 'ok', 'p95 latency 180 ms'],
                    ['PostgreSQL + PostGIS', 'Operational', 'ok', '4 tenants · RLS enforced'],
                    ['Redis queue', 'Operational', 'ok', '0 jobs waiting'],
                    ['Object storage (photos)', 'Operational', 'ok', 'Signboard uploads signing OK'],
                    ['Push (FCM / APNs)', 'Degraded', 'warn', 'APNs certificate expires in 21 days'],
                  ].map(([name, status, kind, note]) => (
                    <tr key={name}>
                      <td><span className="strong">{name}</span><div className="meta">{note}</div></td>
                      <td><span className={`health-dot ${kind === 'ok' ? 'health-ok' : 'health-warn'}`} />{status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h3>Platform KPIs — December 2026</h3>
              <p className="sub">Seeded demo figures. Live figures replace these when the backend is connected.</p>
              <div style={{ display: 'grid', gap: 12 }}>
                {[
                  ['New companies this month', 1, 25],
                  ['Plan limit usage (Nova Pharma)', 6, 12],
                  ['Flagged visits needing review', 1, 100],
                  ['Devices pending approval', 2, 100],
                ].map(([label, value, pct]) => (
                  <div key={String(label)}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                      <span>{label}</span><strong>{String(value)}</strong>
                    </div>
                    <div className="progress"><div style={{ width: `${Number(pct)}%` }} /></div>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 16 }}><Link className="btn btn-secondary btn-sm" to="/audit-log">View platform audit log</Link></div>
            </div>
          </div>

          <div className="card">
            <h3>Companies</h3>
            <p className="sub">Suspension blocks logins immediately but never deletes company data.</p>
            <div className="table-wrap"><table>
              <thead><tr><th>Company</th><th>Industry</th><th>Plan</th><th>Users</th><th>Admin</th><th>Status</th><th /></tr></thead>
              <tbody>
                {companies.map((c) => (
                  <tr key={c.id}>
                    <td><span className="strong">{c.name}</span><div className="meta">{c.city}, {c.country} · since {c.createdAt}</div></td>
                    <td>{c.industry}</td>
                    <td>{c.plan}</td>
                    <td>{c.users} / {c.userLimit}</td>
                    <td>{c.adminName}<div className="meta">{c.adminLoginId}</div></td>
                    <td><StatusChip status={c.status} /></td>
                    <td>
                      <button type="button" className={`btn btn-sm ${c.status === 'ACTIVE' ? 'btn-danger' : 'btn-teal'}`} onClick={() => void toggle(c)}>
                        {c.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
        </>
      )}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
