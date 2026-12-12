import { useEffect, useState, type FormEvent } from 'react';
import { getCompanies, getPolicy, getPolicyHistory, savePolicy } from '../api/service';
import { useAuth } from '../auth/AuthContext';
import type { Company } from '../types';
import { ErrorState, LoadingSkeleton, PageHeader, Toast } from '../components/ui';
import type { Policy } from '../types';

export default function Settings(): JSX.Element {
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState<string>('');
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [history, setHistory] = useState<Policy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async (selectedCompanyId?: string) => {
    setLoading(true); setError('');
    try {
      // FULL-CHECK fix: Super Admin has no company of their own, so the
      // page used to call /companies//policies and 404. They pick a
      // tenant; Company Admin edits their own company.
      let target = selectedCompanyId ?? companyId;
      const all = await getCompanies().catch(() => [] as Company[]);
      setCompanies(all);
      if (isSuperAdmin && !target) {
        target = all[0]?.id ?? '';
        setCompanyId(target);
      }
      const [p, h] = await Promise.all([
        getPolicy(isSuperAdmin ? target || undefined : undefined),
        getPolicyHistory(isSuperAdmin ? target || undefined : undefined),
      ]);
      setPolicy(p); setHistory(h);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load policy.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const company = companies.find((c) => c.id === (isSuperAdmin ? companyId : user?.companyId)) ?? companies[0];

  const set = <K extends keyof Policy>(key: K, value: Policy[K]) =>
    setPolicy((p) => (p ? { ...p, [key]: value } : p));

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSaving(true);
    try {
      const saved = await savePolicy(policy, isSuperAdmin ? companyId : undefined);
      setPolicy(saved);
      setHistory((h) => [...h, saved]);
      setToast(`Policy ${saved.version} published — applies from ${saved.effectiveFrom}. Past records keep their original version.`);
      setTimeout(() => setToast(''), 5000);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save policy.'); }
    finally { setSaving(false); }
  };

  return (
    <div>
      <PageHeader title="Settings & Policy" sub={`Versioned policy${company ? ` for ${company.name}` : ''}. Policy is configuration, not code — a change applies from its effective date and never alters past records. Every change is audited and affected employees are notified.`} />
      {isSuperAdmin ? (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="field" style={{ margin: 0, maxWidth: 360 }}>
            <label htmlFor="settingsCompany">Company</label>
            <select id="settingsCompany" value={companyId} onChange={(e) => { setCompanyId(e.target.value); void load(e.target.value); }}>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading || !policy ? <LoadingSkeleton rows={8} /> : (
        <div className="grid two">
          <form className="card" onSubmit={onSave}>
            <h3>Current policy — {policy.version} <span style={{ fontWeight: 400, color: 'var(--muted)', fontSize: 13 }}>· effective {policy.effectiveFrom}</span></h3>
            <div className="field"><label htmlFor="duty">Duty windows</label>
              <input id="duty" value={policy.dutyWindows} onChange={(e) => set('dutyWindows', e.target.value)} />
              <div className="hint">Per weekday; an end after midnight belongs to the start date.</div>
            </div>
            <div className="form-grid">
              <div className="field"><label htmlFor="grace">Grace period (minutes)</label><input id="grace" type="number" min={0} max={120} value={policy.graceMinutes} onChange={(e) => set('graceMinutes', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="radius">Geofence radius (m)</label><input id="radius" type="number" min={10} max={200} value={policy.geofenceRadiusM} onChange={(e) => set('geofenceRadiusM', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="acc">Max GPS accuracy (m)</label><input id="acc" type="number" min={5} max={100} value={policy.maxGpsAccuracyM} onChange={(e) => set('maxGpsAccuracyM', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="minv">Minimum visit (minutes)</label><input id="minv" type="number" min={1} max={60} value={policy.minVisitMinutes} onChange={(e) => set('minVisitMinutes', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="tol">Plan time tolerance (min)</label><input id="tol" type="number" min={0} max={120} value={policy.planTimeToleranceMinutes} onChange={(e) => set('planTimeToleranceMinutes', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="track">Tracking mode</label>
                <select id="track" value={policy.trackingMode} onChange={(e) => set('trackingMode', e.target.value)}>
                  <option value="PERIODIC_DURING_DUTY">Periodic during duty</option>
                  <option value="EVENTS_ONLY">Events only (attendance + visits)</option>
                  <option value="ACTIVE_VISIT_ONLY">Active visit only</option>
                  <option value="OFF">Off</option>
                </select>
              </div>
              <div className="field"><label htmlFor="outside">Outside-duty visit</label>
                <select id="outside" value={policy.outsideDutyVisit} onChange={(e) => set('outsideDutyVisit', e.target.value)}>
                  <option value="ALLOWED_WITH_REASON">Allowed with reason</option>
                  <option value="ALLOWED">Allowed</option>
                  <option value="FLAGGED">Flagged</option>
                  <option value="BLOCKED">Blocked</option>
                </select>
              </div>
              <div className="field"><label htmlFor="mock">Mock location / root / emulator</label>
                <select id="mock" value={policy.mockLocationAction} onChange={(e) => set('mockLocationAction', e.target.value)}>
                  <option value="BLOCK">Block</option>
                  <option value="FLAG">Flag only</option>
                </select>
              </div>
              <div className="field"><label htmlFor="devBy">Device approval by</label>
                <select id="devBy" value={policy.deviceApprovalBy} onChange={(e) => set('deviceApprovalBy', e.target.value)}>
                  <option value="DIRECT_SUPERIOR">Direct superior</option>
                  <option value="HEAD_OFFICE">Head Office</option>
                </select>
              </div>
              <div className="field"><label htmlFor="rec">Auto recovery limit (per 30 days)</label><input id="rec" type="number" min={0} max={10} value={policy.autoRecoveryLimit} onChange={(e) => set('autoRecoveryLimit', Number(e.target.value))} /></div>
            </div>
            <div className="form-grid">
              <div className="field"><label htmlFor="sa">Suggested visits — Class A / month</label><input id="sa" type="number" min={0} max={12} value={policy.visitSuggestionA} onChange={(e) => set('visitSuggestionA', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="sb">Suggested visits — Class B / month</label><input id="sb" type="number" min={0} max={12} value={policy.visitSuggestionB} onChange={(e) => set('visitSuggestionB', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="sc">Suggested visits — Class C / month</label><input id="sc" type="number" min={0} max={12} value={policy.visitSuggestionC} onChange={(e) => set('visitSuggestionC', Number(e.target.value))} /></div>
              <div className="field"><label htmlFor="ti">Tracking interval (minutes)</label><input id="ti" value={policy.trackingIntervalMinutes} onChange={(e) => set('trackingIntervalMinutes', e.target.value)} /><div className="hint">Default 10–15 min; grows below 20% battery.</div></div>
            </div>
            <div style={{ display: 'flex', gap: 16, marginBottom: 16, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, fontWeight: 500 }}>
                <input type="checkbox" checked={policy.extendedDuty} onChange={(e) => set('extendedDuty', e.target.checked)} /> Extended duty
              </label>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, fontWeight: 500 }}>
                <input type="checkbox" checked={policy.autoRecovery} onChange={(e) => set('autoRecovery', e.target.checked)} /> Auto recovery on reinstall
              </label>
            </div>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Publishing…' : 'Publish as new version'}</button>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0 0' }}>Saving publishes a new version (v1.x). The server enforces policy; the app downloads it for display and early checks only.</p>
          </form>

          <div>
            <div className="card" style={{ marginBottom: 16 }}>
              <h3>Policy history</h3>
              <p className="sub">Each attendance and visit record stores the policy version it was judged under.</p>
              <table>
                <thead><tr><th>Version</th><th>Effective</th><th>Geofence</th><th>Min visit</th></tr></thead>
                <tbody>
                  {[...history].reverse().map((h) => (
                    <tr key={h.version}>
                      <td><strong>{h.version}</strong>{h.version === policy.version ? ' · current' : ''}</td>
                      <td>{h.effectiveFrom}</td><td>{h.geofenceRadiusM} m</td><td>{h.minVisitMinutes} min</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card">
              <h3>Company profile</h3>
              <dl className="kv">
                <dt>Company</dt><dd>{company?.name ?? user?.companyName ?? '—'}</dd>
                <dt>Plan</dt><dd>{company ? `${company.plan} — ${company.userLimit} users (${company.users} used)` : '—'}</dd>
                <dt>Timezone</dt><dd>{company?.timezone ?? 'Asia/Karachi'}</dd>
                <dt>Industry</dt><dd>{company?.industry ?? '—'}</dd>
                <dt>Head Office role</dt><dd>Company Admin</dd>
                <dt>Retention</dt><dd>Audit log: 7 years · Visits: 5 years · Tracking points: 90 days</dd>
              </dl>
              <p style={{ fontSize: 12, color: 'var(--muted)' }}>Optional proof (clinic QR code, geo-tagged photo, selfie liveness) is off by default in v1.0 — phase 2 candidates behind feature toggles.</p>
            </div>
          </div>
        </div>
      )}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
