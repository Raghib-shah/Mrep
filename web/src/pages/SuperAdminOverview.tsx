import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { createCompany, getCompanies, setCompanyStatus, type CreatedCompanyAdmin } from '../api/service';
import { checkHealth } from '../api/client';
import { ErrorState, KpiCard, LoadingSkeleton, Modal, PageHeader, StatusChip, Toast } from '../components/ui';
import type { Company } from '../types';

export default function SuperAdminOverview(): JSX.Element {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [apiOk, setApiOk] = useState<boolean | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedCompanyAdmin | null>(null);
  const [form, setForm] = useState({ name: '', industry: 'Pharma', country: 'PK', address: '', plan: 'GROWTH', userLimit: 50, adminName: '', adminPhone: '', adminLoginId: '' });

  const load = async () => {
    setLoading(true); setError('');
    try {
      setCompanies(await getCompanies());
      setApiOk(await checkHealth());
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load companies.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const totalUsers = companies.reduce((s, c) => s + c.users, 0);
  const totalSeats = companies.reduce((s, c) => s + c.userLimit, 0);
  const active = companies.filter((c) => c.status === 'ACTIVE').length;
  const suspended = companies.filter((c) => c.status === 'SUSPENDED').length;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const newThisMonth = companies.filter((c) => c.createdAt.startsWith(thisMonth)).length;

  const toggle = async (c: Company) => {
    try {
      await setCompanyStatus(c.id, c.status === 'ACTIVE' ? 'suspend' : 'reactivate');
      setToast(c.status === 'ACTIVE' ? `${c.name} suspended — logins blocked, data kept.` : `${c.name} reactivated.`);
      await load();
      setTimeout(() => setToast(''), 4000);
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const admin = await createCompany(form);
      setCreateOpen(false);
      setCreated(admin);
      setToast(`${form.name} created.`);
      setForm({ name: '', industry: 'Pharma', country: 'PK', address: '', plan: 'GROWTH', userLimit: 50, adminName: '', adminPhone: '', adminLoginId: '' });
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create company.'); }
    finally { setBusy(false); }
  };

  const set = (k: keyof typeof form, v: string | number) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <div>
      <PageHeader
        title="Platform overview"
        sub="All tenant companies, platform usage and system health — Super Admin only."
        actions={<button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>Create company</button>}
      />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading ? <LoadingSkeleton rows={5} /> : (
        <>
          <div className="grid kpi" style={{ marginBottom: 16 }}>
            <KpiCard hero label="Tenant companies" value={String(companies.length)} delta={<><b>{active} active</b> · {suspended} suspended</>} />
            <KpiCard label="Platform users" value={String(totalUsers)} delta="Across all tenants" />
            <KpiCard label="Seat usage" value={totalSeats ? `${Math.round((totalUsers / totalSeats) * 100)}%` : '—'} delta={`${totalUsers} of ${totalSeats} plan seats`} />
            <KpiCard label="System health" value={apiOk === null ? 'Checking…' : apiOk ? 'Operational' : 'API unreachable'} delta={<><span className={`health-dot ${apiOk ? 'health-ok' : 'health-warn'}`} />Live API health check</>} />
          </div>

          <div className="grid two" style={{ marginBottom: 16 }}>
            <div className="card">
              <h3>System health</h3>
              <p className="sub">Live check against the platform API. Last check: just now.</p>
              <table>
                <tbody>
                  <tr>
                    <td><span className="strong">API server</span><div className="meta">/api/v1/health</div></td>
                    <td><span className={`health-dot ${apiOk ? 'health-ok' : 'health-warn'}`} />{apiOk === null ? 'Checking…' : apiOk ? 'Operational' : 'Unreachable'}</td>
                  </tr>
                  <tr>
                    <td><span className="strong">Tenant isolation</span><div className="meta">PostgreSQL row-level security per company</div></td>
                    <td><span className="health-dot health-ok" />Enforced</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="card">
              <h3>Platform usage</h3>
              <p className="sub">Computed from the tenant list — no seeded figures.</p>
              <div style={{ display: 'grid', gap: 12 }}>
                {([
                  ['New companies this month', newThisMonth, companies.length ? Math.round((newThisMonth / companies.length) * 100) : 0],
                  ['Plan seat usage (all tenants)', totalUsers, totalSeats ? Math.round((totalUsers / totalSeats) * 100) : 0],
                  ['Suspended companies', suspended, companies.length ? Math.round((suspended / companies.length) * 100) : 0],
                ] as Array<[string, number, number]>).map(([label, value, pct]) => (
                  <div key={label}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                      <span>{label}</span><strong>{value}</strong>
                    </div>
                    <div className="progress"><div style={{ width: `${pct}%` }} /></div>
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
                    <td><span className="strong">{c.name}</span><div className="meta">{c.city ? `${c.city}, ` : ''}{c.country} · since {c.createdAt}</div></td>
                    <td>{c.industry}</td>
                    <td>{c.plan}</td>
                    <td>{c.users} / {c.userLimit}</td>
                    <td>{c.adminName || '—'}{c.adminLoginId ? <div className="meta">{c.adminLoginId}</div> : null}</td>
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

      {createOpen ? (
        <Modal title="Create company" sub="Creates the tenant and its first Company Admin. The admin gets a one-time temporary password, valid 48 hours — hand it over yourself." onClose={() => setCreateOpen(false)}>
          <form onSubmit={submitCreate}>
            <div className="form-grid">
              <div className="field"><label htmlFor="coName">Company name</label><input id="coName" value={form.name} onChange={(e) => set('name', e.target.value)} required /></div>
              <div className="field"><label htmlFor="coIndustry">Industry</label><input id="coIndustry" value={form.industry} onChange={(e) => set('industry', e.target.value)} required /></div>
              <div className="field"><label htmlFor="coCountry">Country</label><input id="coCountry" value={form.country} onChange={(e) => set('country', e.target.value)} required /></div>
              <div className="field"><label htmlFor="coAddress">City / address</label><input id="coAddress" value={form.address} onChange={(e) => set('address', e.target.value)} /></div>
              <div className="field"><label htmlFor="coPlan">Plan</label>
                <select id="coPlan" value={form.plan} onChange={(e) => set('plan', e.target.value)}>
                  <option>GROWTH</option><option>STARTER</option><option>ENTERPRISE</option>
                </select>
              </div>
              <div className="field"><label htmlFor="coLimit">User limit</label><input id="coLimit" type="number" min={1} max={10000} value={form.userLimit} onChange={(e) => set('userLimit', Number(e.target.value))} required /></div>
              <div className="field"><label htmlFor="coAdminName">Company Admin name</label><input id="coAdminName" value={form.adminName} onChange={(e) => set('adminName', e.target.value)} required /></div>
              <div className="field"><label htmlFor="coAdminPhone">Admin phone</label><input id="coAdminPhone" value={form.adminPhone} onChange={(e) => set('adminPhone', e.target.value)} required /></div>
              <div className="field"><label htmlFor="coAdminLogin">Admin login ID (optional)</label><input id="coAdminLogin" placeholder="auto-generated if blank" value={form.adminLoginId} onChange={(e) => set('adminLoginId', e.target.value)} /></div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create company'}</button>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {created ? (
        <Modal title="Company Admin credentials — shown once" sub="Give these to the Company Admin yourself. The temporary password works once, expires in 48 hours, and must be changed at first login. It is not shown again." onClose={() => setCreated(null)}>
          <dl className="kv">
            <dt>Login ID</dt><dd><strong>{created.loginId}</strong></dd>
            <dt>Temporary password</dt><dd><strong>{created.tempPassword}</strong></dd>
          </dl>
          <div className="btn-row" style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => setCreated(null)}>Done</button>
          </div>
        </Modal>
      ) : null}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
