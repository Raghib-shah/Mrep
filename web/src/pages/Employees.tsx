import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { decideJoiner, exitRequest, getCompanies, getDeviceRequests, getEmployees, getJoinerRequests, requestJoiner, suspendEmployee, decideDevice, karachiToday, type JoinerCredentials } from '../api/service';
import { useAuth } from '../auth/AuthContext';
import { EmptyState, ErrorState, LoadingSkeleton, Modal, PageHeader, StatusChip, Toast } from '../components/ui';
import type { DeviceRequest, Employee, JoinerRequest } from '../types';

type Tab = 'employees' | 'joiners' | 'devices';

export default function Employees(): JSX.Element {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>('employees');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [joiners, setJoiners] = useState<JoinerRequest[]>([]);
  const [devices, setDevices] = useState<DeviceRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [search, setSearch] = useState('');
  const [exitFor, setExitFor] = useState<Employee | null>(null);
  const [exitReason, setExitReason] = useState('Resignation');
  const [exitLastDay, setExitLastDay] = useState(karachiToday());
  const [suspendFor, setSuspendFor] = useState<Employee | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [joinerOpen, setJoinerOpen] = useState(false);
  const [credentials, setCredentials] = useState<JoinerCredentials | null>(null);
  const [companyLine, setCompanyLine] = useState('');
  const [joinerForm, setJoinerForm] = useState({ name: '', phone: '', role: 'MR', territory: '', joiningDate: karachiToday(), managerId: '' });

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [e, j, d] = await Promise.all([getEmployees(), getJoinerRequests(), getDeviceRequests()]);
      setEmployees(e); setJoiners(j); setDevices(d);
      try {
        const companies = await getCompanies();
        const mine = companies.find((c) => c.id === user?.companyId) ?? companies[0];
        if (mine) setCompanyLine(`${mine.name} · ${mine.users} of ${mine.userLimit} plan seats used. `);
      } catch { /* header stays generic */ }
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load employees.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const showToast = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4000); };
  const pendingJoiners = joiners.filter((j) => j.status === 'PENDING').length;
  const pendingDevices = devices.filter((d) => d.status === 'PENDING').length;

  const filtered = useMemo(() => employees.filter((e) =>
    e.name.toLowerCase().includes(search.toLowerCase()) || e.territory.toLowerCase().includes(search.toLowerCase()) || e.loginId.includes(search.toLowerCase()),
  ), [employees, search]);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); await load(); showToast(msg); }
    catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };
  const approveJoiner = async (id: string, name: string) => {
    try {
      const creds = await decideJoiner(id, true);
      await load();
      if (creds) setCredentials(creds);
      else showToast(`Approved — account for ${name} created.`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };
  const submitSuspend = async (e: FormEvent) => {
    e.preventDefault();
    if (!suspendFor) return;
    await act(() => suspendEmployee(suspendFor.id, suspendReason.trim()), `${suspendFor.name} suspended — login, sessions and tracking stopped.`);
    setSuspendFor(null); setSuspendReason('');
  };
  const submitJoiner = async (e: FormEvent) => {
    e.preventDefault();
    await act(() => requestJoiner({ ...joinerForm, managerId: joinerForm.managerId || undefined }), `Joiner request submitted for ${joinerForm.name}. Head Office approval required.`);
    setJoinerOpen(false);
    setJoinerForm({ name: '', phone: '', role: 'MR', territory: '', joiningDate: karachiToday(), managerId: '' });
  };

  const submitExit = async (e: FormEvent) => {
    e.preventDefault();
    if (!exitFor) return;
    await act(() => exitRequest(exitFor.id, exitReason, exitLastDay), `Exit request submitted for ${exitFor.name}. Head Office approval required.`);
    setExitFor(null);
  };

  return (
    <div>
      <PageHeader title="Employees" sub={`${companyLine}Joiner requests, device approvals, suspension and exit.`} actions={<button type="button" className="btn btn-primary" onClick={() => setJoinerOpen(true)}>Request joiner</button>} />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'employees'} className={`tab${tab === 'employees' ? ' active' : ''}`} onClick={() => setTab('employees')}>Employees ({employees.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'joiners'} className={`tab${tab === 'joiners' ? ' active' : ''}`} onClick={() => setTab('joiners')}>Joiner requests ({pendingJoiners} pending)</button>
        <button type="button" role="tab" aria-selected={tab === 'devices'} className={`tab${tab === 'devices' ? ' active' : ''}`} onClick={() => setTab('devices')}>Device approvals ({pendingDevices} pending)</button>
      </div>

      {loading ? <LoadingSkeleton /> : tab === 'employees' ? (
        <div className="card">
          <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
            <input aria-label="Search employees" placeholder="Search name, territory or login ID…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ height: 40, padding: '0 12px', border: '1px solid var(--border)', borderRadius: 12, flex: '1 1 240px' }} />
          </div>
          {filtered.length === 0 ? <EmptyState icon="◉" title="No employees match" body="Try a different name, territory or login ID." /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Employee</th><th>Role</th><th>Territory</th><th>Device</th><th>Account state</th><th>Today</th><th>Actions</th></tr></thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id}>
                    <td><span className="strong">{e.name}</span><div className="meta">{e.loginId} · {e.phone}</div></td>
                    <td>{e.role}</td>
                    <td>{e.territory}<div className="meta">Reports to {e.managerName}</div></td>
                    <td>{e.deviceStatus}<div className="meta">{e.deviceModel ?? 'No device yet'}</div></td>
                    <td><StatusChip status={e.state} /></td>
                    <td><StatusChip status={e.todayStatus} /></td>
                    <td>
                      <div className="btn-row">
                        {e.state === 'ACTIVE' ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSuspendFor(e)}>Suspend</button> : null}
                        {e.state === 'ACTIVE' || e.state === 'SUSPENDED' || e.state === 'SCHEDULED' ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setExitFor(e)}>Exit…</button> : null}
                        {e.state === 'SUSPENDED' ? <span className="meta">Head Office decides restore or exit (7-day reminder).</span> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '16px 0 0' }}>
            Nobody approves their own exit, device or account. Suspended accounts keep all history — accounts are archived, never deleted.
          </p>
        </div>
      ) : tab === 'joiners' ? (
        <div className="card">
          <h3>Joiner requests — Head Office approval</h3>
          <p className="sub">On approval the system creates the account (Scheduled until the joining date) and issues a one-time temporary password valid 48 hours.</p>
          {joiners.filter((j) => j.status === 'PENDING').length === 0 ? <EmptyState icon="✓" title="No pending joiner requests" body="New employee requests from managers will appear here for Head Office approval." /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Candidate</th><th>Role / territory</th><th>Joining</th><th>Requested by</th><th>Actions</th></tr></thead>
              <tbody>
                {joiners.map((j) => (
                  <tr key={j.id}>
                    <td><span className="strong">{j.name}</span><div className="meta">{j.phone}</div></td>
                    <td>{j.role}<div className="meta">{j.territory}</div></td>
                    <td>{j.joiningDate}</td>
                    <td>{j.requestedBy}<div className="meta">{j.requestedAt}</div></td>
                    <td>
                      {j.status === 'PENDING' ? (
                        <div className="btn-row">
                          <button type="button" className="btn btn-teal btn-sm" onClick={() => void approveJoiner(j.id, j.name)}>Approve</button>
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => void act(() => decideJoiner(j.id, false, 'Rejected by Head Office.'), `Joiner request for ${j.name} rejected.`)}>Reject</button>
                        </div>
                      ) : <StatusChip status={j.status} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>
      ) : (
        <div className="card">
          <h3>Device approvals — one user, one phone</h3>
          <p className="sub">Until the phone is approved there is no attendance, no visit, and no doctor data is downloaded. Confirm the employee by phone call before approving.</p>
          {devices.filter((d) => d.status === 'PENDING').length === 0 ? <EmptyState icon="✓" title="No pending device requests" body="New phone registrations and replacements will appear here." /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Employee</th><th>Device</th><th>Integrity</th><th>Requested</th><th>Actions</th></tr></thead>
              <tbody>
                {devices.map((d) => (
                  <tr key={d.id}>
                    <td><span className="strong">{d.employeeName}</span><div className="meta">{d.loginId}</div></td>
                    <td>{d.model}<div className="meta">{d.os}</div></td>
                    <td><StatusChip status={d.integrity === 'Passed' ? 'Verified' : 'Rejected'} /></td>
                    <td>{d.requestedAt}</td>
                    <td>
                      {d.status === 'PENDING' ? (
                        <div className="btn-row">
                          <button type="button" className="btn btn-teal btn-sm" onClick={() => void act(() => decideDevice(d.id, true), `Device approved for ${d.employeeName}. Old phone (if any) is unbound at once.`)}>Approve</button>
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => void act(() => decideDevice(d.id, false), `Device rejected for ${d.employeeName}. That phone is blocked.`)}>Reject</button>
                        </div>
                      ) : <StatusChip status={d.status} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>
      )}

      {exitFor ? (
        <Modal title={`Exit request — ${exitFor.name}`} sub="Head Office approves. The exit checklist (reassign doctors, territory and future visits; close pending DCRs; record return of company items) runs before the last working day." onClose={() => setExitFor(null)}>
          <form onSubmit={submitExit}>
            <div className="field">
              <label htmlFor="exitReason">Reason</label>
              <select id="exitReason" value={exitReason} onChange={(e) => setExitReason(e.target.value)}>
                <option>Resignation</option><option>Termination</option><option>Transfer</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="exitLastDay">Last working day</label>
              <input id="exitLastDay" type="date" value={exitLastDay} onChange={(e) => setExitLastDay(e.target.value)} required />
              <div className="hint">On the last working day login is disabled, sessions are revoked and the device key is removed. A 24-hour final sync window accepts records created before the exit (flagged for review).</div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Submit exit request</button>
              <button type="button" className="btn btn-secondary" onClick={() => setExitFor(null)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {suspendFor ? (
        <Modal title={`Suspend — ${suspendFor.name}`} sub="Login, sessions and tracking stop at once. History is kept; Head Office decides restore or exit." onClose={() => setSuspendFor(null)}>
          <form onSubmit={submitSuspend}>
            <div className="field"><label htmlFor="suspendReason">Reason (required, audited)</label>
              <input id="suspendReason" value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} required />
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Suspend employee</button>
              <button type="button" className="btn btn-secondary" onClick={() => setSuspendFor(null)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {joinerOpen ? (
        <Modal title="Request joiner" sub="Head Office approves. On approval the account is created (Scheduled until the joining date) with a one-time temporary password valid 48 hours." onClose={() => setJoinerOpen(false)}>
          <form onSubmit={submitJoiner}>
            <div className="form-grid">
              <div className="field"><label htmlFor="jName">Full name</label><input id="jName" value={joinerForm.name} onChange={(e) => setJoinerForm({ ...joinerForm, name: e.target.value })} required /></div>
              <div className="field"><label htmlFor="jPhone">Phone</label><input id="jPhone" value={joinerForm.phone} onChange={(e) => setJoinerForm({ ...joinerForm, phone: e.target.value })} required /></div>
              <div className="field"><label htmlFor="jRole">Role</label>
                <select id="jRole" value={joinerForm.role} onChange={(e) => setJoinerForm({ ...joinerForm, role: e.target.value })}>
                  <option>MR</option><option>ASM</option><option>RSM</option><option>GM</option><option>MD</option>
                </select>
              </div>
              <div className="field"><label htmlFor="jTerritory">Territory</label><input id="jTerritory" value={joinerForm.territory} onChange={(e) => setJoinerForm({ ...joinerForm, territory: e.target.value })} /></div>
              <div className="field"><label htmlFor="jJoining">Joining date</label><input id="jJoining" type="date" value={joinerForm.joiningDate} onChange={(e) => setJoinerForm({ ...joinerForm, joiningDate: e.target.value })} required /></div>
              <div className="field"><label htmlFor="jManager">Reports to</label>
                <select id="jManager" value={joinerForm.managerId} onChange={(e) => setJoinerForm({ ...joinerForm, managerId: e.target.value })}>
                  <option value="">— default —</option>
                  {employees.filter((e) => e.role !== 'MR').map((e) => <option key={e.id} value={e.id}>{e.name} ({e.role})</option>)}
                </select>
              </div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Submit joiner request</button>
              <button type="button" className="btn btn-secondary" onClick={() => setJoinerOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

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
