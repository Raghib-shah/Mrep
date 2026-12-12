import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { addPlanEntry, approvePlan, copyPreviousPlan, createTourPlan, getDoctors, getEmployees, getTourPlans, karachiToday, submitPlan } from '../api/service';
import { useAuth } from '../auth/AuthContext';
import { EmptyState, ErrorState, LoadingSkeleton, Modal, PageHeader, StatusChip, Toast } from '../components/ui';
import type { Doctor, Employee, TourPlan } from '../types';

const MANAGER_ROLES = ['COMPANY_ADMIN', 'MD', 'GM', 'RSM', 'ASM'];

const TODAY = karachiToday();
const MONTH = TODAY.slice(0, 7);
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function daysInMonth(year: number, month: number): Date[] {
  const out: Date[] = [];
  const d = new Date(year, month - 1, 1);
  while (d.getMonth() === month - 1) { out.push(new Date(d)); d.setDate(d.getDate() + 1); }
  return out;
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function TourPlans(): JSX.Element {
  const { user } = useAuth();
  // SECURITY-AUDIT fix: the Approve/Copy/Add buttons were shown to every
  // role — an MR could approve their own plan from the UI. Managers only;
  // the backend enforces this too. Submit stays: an MR submits their own
  // draft, a manager may submit a draft they own.
  const isManager = !!user && MANAGER_ROLES.includes(user.role);
  const [plans, setPlans] = useState<TourPlan[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [selectedMr, setSelectedMr] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [newDate, setNewDate] = useState(TODAY);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMr, setCreateMr] = useState('');
  const [newStart, setNewStart] = useState('09:30');
  const [newEnd, setNewEnd] = useState('10:15');
  const [newDoctor, setNewDoctor] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [p, e, d] = await Promise.all([getTourPlans(MONTH), getEmployees(), getDoctors()]);
      setPlans(p); setEmployees(e); setDoctors(d);
      const mrs = p.map((x) => x.employeeId);
      if (!selectedMr && mrs.length > 0) setSelectedMr(mrs[0]);
      if (!newDoctor && d.length > 0) setNewDoctor(d[0].id);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load tour plans.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = useMemo(() => plans.find((p) => p.employeeId === selectedMr) ?? plans[0], [plans, selectedMr]);
  const mrs = employees.filter((e) => e.role === 'MR');
  const [year, month] = MONTH.split('-').map(Number);
  const monthDays = daysInMonth(year, month);
  const leadBlanks = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
  const prevMonthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long' }).format(new Date(year, month - 2, 1));
  const monthStart = `${MONTH}-01`;
  const monthEnd = iso(new Date(year, month, 0));

  const act = async (fn: () => Promise<void>, msg: string) => {
    try { await fn(); await load(); setToast(msg); setTimeout(() => setToast(''), 4000); }
    catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };

  const submitAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!plan) return;
    if (newEnd <= newStart) { setError('End time must be after start time.'); return; }
    await act(() => addPlanEntry(plan.id, { date: newDate, startTime: newStart, endTime: newEnd, doctorId: newDoctor }), 'Visit added to the plan. The MR is notified at once.');
    setAddOpen(false);
  };

  const completed = plan ? plan.entries.filter((x) => x.status === 'Verified' || x.status === 'Flagged').length : 0;

  return (
    <div>
      <PageHeader
        title={`Tour Plans — ${monthLabel}`}
        sub="Monthly tour plans per MR. Suggested frequency: Class A 4/month, B 2/month, C 1/month. The system warns about closed clinics, double-booked MRs, short travel time and slots outside the duty window."
        actions={plan ? (
          <>
            {isManager ? <button type="button" className="btn btn-secondary" onClick={() => void act(() => copyPreviousPlan(plan.id, MONTH), `Copied ${prevMonthLabel} entries into ${monthLabel} for ${plan.employeeName}.`)}>Copy from {prevMonthLabel}</button> : null}
            {isManager ? <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(true)}>Create plan</button> : null}
            {isManager ? <button type="button" className="btn btn-secondary" onClick={() => setAddOpen(true)}>Add visit</button> : null}
            {plan.status === 'Draft' && (isManager || plan.employeeId === user?.id) ? <button type="button" className="btn btn-primary" onClick={() => void act(() => submitPlan(plan.id), 'Plan submitted for manager approval.')}>Submit</button> : null}
            {plan.status === 'Submitted' && isManager ? <button type="button" className="btn btn-teal" onClick={() => void act(() => approvePlan(plan.id), `Plan approved for ${plan.employeeName}. The MR is notified by push.`)}>Approve plan</button> : null}
          </>
        ) : isManager ? <button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}>Create plan</button> : undefined}
      />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading ? <LoadingSkeleton /> : !plan ? (
        <EmptyState icon="▦" title={`No tour plans for ${monthLabel}`} body="Create a plan for an MR, then add visits to it." />
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
            <label htmlFor="mrSelect" style={{ fontWeight: 600, fontSize: 13 }}>Medical Representative</label>
            <select id="mrSelect" value={plan.employeeId} onChange={(e) => setSelectedMr(e.target.value)} style={{ height: 40, padding: '0 12px', border: '1px solid var(--border)', borderRadius: 12 }}>
              {plans.map((p) => <option key={p.id} value={p.employeeId}>{p.employeeName} — {p.entries.length} visits</option>)}
            </select>
            <StatusChip status={plan.status} />
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>{completed} of {plan.entries.length} visits completed · updated {plan.updatedAt}</span>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <div className="cal" role="grid" aria-label={`${monthLabel} tour plan calendar`}>
              {DAYS.map((d) => <div key={d} className="cal-head">{d}</div>)}
              {Array.from({ length: leadBlanks }).map((_, i) => <div key={`blank-${i}`} className="cal-day other" />)}
              {monthDays.map((day) => {
                const dateStr = iso(day);
                const entries = plan.entries.filter((e) => e.date === dateStr);
                const isToday = dateStr === TODAY;
                const isSunday = day.getDay() === 0;
                return (
                  <div key={dateStr} className={`cal-day${isToday ? ' today' : ''}${isSunday ? ' other' : ''}`} role="gridcell" aria-label={`${dateStr}${entries.length ? `, ${entries.length} visit(s)` : ''}`}>
                    <div className="dnum">{day.getDate()}{isSunday ? ' · off' : ''}</div>
                    {entries.map((e) => (
                      <div key={e.id} className={`cal-entry ${e.status === 'Verified' ? 'verified' : e.status === 'Flagged' ? 'flagged' : ''}`} title={`${e.doctorName} · ${e.clinicName} · ${e.startTime}–${e.endTime}`}>
                        {e.startTime} {e.doctorName.replace('Dr. ', '')}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0 0' }}>
              Sundays are off (duty windows Mon–Sat 09:00–18:00). A visit outside the plan is allowed with a reason — it is flagged for review.
            </p>
          </div>

          <div className="card">
            <h3>Plan entries — {plan.employeeName}</h3>
            <div className="table-wrap"><table>
              <thead><tr><th>Date</th><th>Time</th><th>Doctor</th><th>Clinic</th><th>Priority</th><th>Status</th></tr></thead>
              <tbody>
                {[...plan.entries].sort((a, b) => a.date.localeCompare(b.date)).map((e) => (
                  <tr key={e.id}>
                    <td>{e.date}</td><td>{e.startTime}–{e.endTime}</td>
                    <td><span className="strong">{e.doctorName}</span></td><td>{e.clinicName}</td>
                    <td><span className="chip chip-blue">Class {e.priority}</span></td>
                    <td><StatusChip status={e.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '16px 0 0' }}>
              MRs in the team: {mrs.map((m) => m.name).join(', ')}. Managers may change any entry at any time — every change stores who, when, old and new value.
            </p>
          </div>
        </>
      )}

      {addOpen && plan ? (
        <Modal title="Add visit to plan" sub={`${plan.employeeName} · ${monthLabel}`} onClose={() => setAddOpen(false)}>
          <form onSubmit={submitAdd}>
            <div className="form-grid">
              <div className="field"><label htmlFor="nd">Date</label><input id="nd" type="date" value={newDate} min={monthStart} max={monthEnd} onChange={(e) => setNewDate(e.target.value)} required /></div>
              <div className="field"><label htmlFor="ndoc">Doctor</label>
                <select id="ndoc" value={newDoctor} onChange={(e) => setNewDoctor(e.target.value)}>
                  {doctors.map((d) => <option key={d.id} value={d.id}>{d.name} — {d.clinicName}</option>)}
                </select>
              </div>
              <div className="field"><label htmlFor="ns">Start time</label><input id="ns" type="time" value={newStart} onChange={(e) => setNewStart(e.target.value)} required /></div>
              <div className="field"><label htmlFor="ne">End time</label><input id="ne" type="time" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} required /></div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Add to plan</button>
              <button type="button" className="btn btn-secondary" onClick={() => setAddOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {createOpen ? (
        <Modal title={`Create tour plan — ${monthLabel}`} sub="One plan per MR per month. Add visits after creating it." onClose={() => setCreateOpen(false)}>
          <form onSubmit={(e) => { e.preventDefault(); const mr = createMr || mrs[0]?.id; if (!mr) { setError('No MR available to plan for.'); return; } void act(() => createTourPlan(mr, MONTH), `Tour plan created for ${monthLabel}.`); setCreateOpen(false); }}>
            <div className="field"><label htmlFor="createMr">Medical Representative</label>
              <select id="createMr" value={createMr || mrs[0]?.id || ''} onChange={(e) => setCreateMr(e.target.value)}>
                {mrs.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Create plan</button>
              <button type="button" className="btn btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
