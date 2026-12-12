import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createClinic, createDoctor, decideClinic, getClinicRequests, getClinics, getDoctors, getEmployees } from '../api/service';
import { googleMapsApiKey, initClinicMap, loadGoogleMaps } from '../api/maps';
import { EmptyState, ErrorState, LoadingSkeleton, Modal, PageHeader, StatusChip, Toast } from '../components/ui';
import type { Clinic, ClinicRequest, Doctor } from '../types';

type Tab = 'doctors' | 'clinics' | 'queue';

export default function DoctorsClinics(): JSX.Element {
  const [tab, setTab] = useState<Tab>('doctors');
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [queue, setQueue] = useState<ClinicRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [selectedClinic, setSelectedClinic] = useState<Clinic | null>(null);
  const [liveMap, setLiveMap] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [clinicOpen, setClinicOpen] = useState(false);
  const [mrs, setMrs] = useState<Array<{ id: string; name: string }>>([]);
  const [doctorForm, setDoctorForm] = useState({ name: '', specialization: '', doctorClass: 'B', territory: '', assignedMrId: '' });
  const [clinicForm, setClinicForm] = useState({ doctorId: '', name: '', address: '', lat: '', lng: '', radiusM: 40, visitingHours: '09:00 – 17:00' });
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapsKey = googleMapsApiKey();

  useEffect(() => {
    let cancelled = false;
    if (!selectedClinic || !mapsKey) { setLiveMap(false); return; }
    void loadGoogleMaps().then((ok) => { if (!cancelled) setLiveMap(ok); });
    return () => { cancelled = true; };
  }, [selectedClinic, mapsKey]);

  useEffect(() => {
    if (liveMap && selectedClinic && mapRef.current) {
      initClinicMap(mapRef.current, { lat: selectedClinic.lat, lng: selectedClinic.lng, name: selectedClinic.name, radiusM: selectedClinic.radiusM });
    }
  }, [liveMap, selectedClinic]);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const [d, c, q] = await Promise.all([getDoctors(), getClinics(), getClinicRequests()]);
      setDoctors(d); setClinics(c); setQueue(q);
      try {
        const employees = await getEmployees();
        setMrs(employees.filter((e) => e.role === 'MR').map((e) => ({ id: e.id, name: e.name })));
      } catch { /* MR picker stays empty */ }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load doctors and clinics.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const pending = queue.filter((q) => q.status === 'PENDING').length;
  const submitDoctor = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await createDoctor({ ...doctorForm, assignedMrId: doctorForm.assignedMrId || undefined });
      setDoctorOpen(false);
      setDoctorForm({ name: '', specialization: '', doctorClass: 'B', territory: '', assignedMrId: '' });
      setToast('Doctor added. Add their clinic so visits can be planned there.');
      await load(); setTimeout(() => setToast(''), 4000);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not add doctor.'); }
  };
  const submitClinic = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await createClinic({
        doctorId: clinicForm.doctorId, name: clinicForm.name, address: clinicForm.address,
        lat: Number(clinicForm.lat), lng: Number(clinicForm.lng),
        radiusM: Number(clinicForm.radiusM) || 40, visitingHours: clinicForm.visitingHours,
      });
      setClinicOpen(false);
      setClinicForm({ doctorId: '', name: '', address: '', lat: '', lng: '', radiusM: 40, visitingHours: '09:00 – 17:00' });
      setToast('Clinic added with its geofence pin.');
      await load(); setTimeout(() => setToast(''), 4000);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not add clinic.'); }
  };
  const act = async (id: string, approve: boolean) => {
    try {
      await decideClinic(id, approve);
      setToast(approve ? 'Clinic pin approved — the location can now enter tour plans.' : 'Clinic pin rejected with reason recorded.');
      await load();
      setTimeout(() => setToast(''), 4000);
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.'); }
  };

  return (
    <div>
      <PageHeader title="Doctors & Clinics" sub="CRM records for doctors and their clinic locations. Only approved locations can enter a tour plan."
        actions={<><button type="button" className="btn btn-secondary" onClick={() => setDoctorOpen(true)}>Add doctor</button><button type="button" className="btn btn-primary" onClick={() => setClinicOpen(true)}>Add clinic</button></>} />
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'doctors'} className={`tab${tab === 'doctors' ? ' active' : ''}`} onClick={() => setTab('doctors')}>Doctors ({doctors.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'clinics'} className={`tab${tab === 'clinics' ? ' active' : ''}`} onClick={() => setTab('clinics')}>Clinics ({clinics.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'queue'} className={`tab${tab === 'queue' ? ' active' : ''}`} onClick={() => setTab('queue')}>Pinning approval queue ({pending} pending)</button>
      </div>

      {loading ? <LoadingSkeleton /> : tab === 'doctors' ? (
        <div className="card">
          {doctors.length === 0 ? <EmptyState icon="✚" title="No doctors yet" body="MRs submit doctor requests from the mobile app; approved doctors appear here." /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Doctor</th><th>Specialization</th><th>Class</th><th>Clinic</th><th>Assigned MR</th><th>Suggested / month</th><th>Status</th></tr></thead>
              <tbody>
                {doctors.map((d) => (
                  <tr key={d.id}>
                    <td><span className="strong">{d.name}</span><div className="meta">{d.territory}</div></td>
                    <td>{d.specialization}</td>
                    <td><span className="chip chip-blue">Class {d.doctorClass}</span></td>
                    <td>{d.clinicName}</td>
                    <td>{d.assignedMr}</td>
                    <td>{d.suggestedVisitsPerMonth} visits</td>
                    <td><StatusChip status={d.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          <p style={{ fontSize: 12, color: 'var(--muted)', margin: '16px 0 0' }}>Visit frequency follows doctor class — A: 4/month, B: 2/month, C: 1/month (policy, configurable).</p>
        </div>
      ) : tab === 'clinics' ? (
        <div className="grid two">
          <div className="card">
            <h3>Approved clinics</h3>
            <p className="sub">Select a clinic to see its pin and geofence.</p>
            <div className="table-wrap"><table>
              <thead><tr><th>Clinic</th><th>Radius</th><th>Hours</th><th /></tr></thead>
              <tbody>
                {clinics.map((c) => (
                  <tr key={c.id} style={selectedClinic?.id === c.id ? { background: '#eff6ff' } : undefined}>
                    <td><span className="strong">{c.name}</span><div className="meta">{c.address}</div></td>
                    <td>{c.radiusM} m</td>
                    <td>{c.visitingHours}</td>
                    <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedClinic(c)}>Map</button></td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
          <div className="card">
            <h3>{selectedClinic ? selectedClinic.name : 'Clinic pin'}</h3>
            <p className="sub">{selectedClinic ? `${selectedClinic.lat.toFixed(4)}, ${selectedClinic.lng.toFixed(4)} · Geofence radius ${selectedClinic.radiusM} m` : 'Pick a clinic on the left to preview its pinned location.'}</p>
            {liveMap && selectedClinic ? (
              <div ref={mapRef} className="map-live" role="img" aria-label={`Live map showing the pinned location of ${selectedClinic.name} with a ${selectedClinic.radiusM} metre geofence circle`} />
            ) : (
              <div className="map-placeholder" role="img" aria-label={selectedClinic ? `Map placeholder showing the pinned location of ${selectedClinic.name} with a ${selectedClinic.radiusM} metre geofence circle` : 'Map placeholder'}>
                {selectedClinic ? (
                  <>
                    <div className="map-radius" />
                    <div className="map-pin"><div className="pin" /><div className="pin-label">{selectedClinic.name}</div></div>
                    <div className="map-caption">Geofence {selectedClinic.radiusM} m · {selectedClinic.visitingHours}</div>
                  </>
                ) : <div className="map-caption">No clinic selected</div>}
              </div>
            )}
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0 0' }}>
              {liveMap && selectedClinic
                ? `Live Google Map — pin and ${selectedClinic.radiusM} m geofence for ${selectedClinic.name}. Pins are captured on the phone from several GPS readings over ~15 seconds (best reading kept) with a time- and location-stamped signboard photo.`
                : 'Map placeholder — set VITE_GOOGLE_MAPS_API_KEY in web/.env to show the live map (see STEP5-REPORT.md). Pins are captured on the phone from several GPS readings over ~15 seconds (best reading kept) with a time- and location-stamped signboard photo.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="card">
          <h3>Pinning approval queue</h3>
          <p className="sub">The MR stood at the clinic and tapped Pin Location. Review the pin, signboard photo, address and the phone&apos;s integrity result before approving.</p>
          {pending === 0 ? <EmptyState icon="✓" title="Queue is clear" body="New clinic pins from MRs will appear here for manager approval." /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Doctor &amp; clinic</th><th>Coordinates</th><th>Requested by</th><th>Integrity</th><th>Actions</th></tr></thead>
              <tbody>
                {queue.map((q) => (
                  <tr key={q.id}>
                    <td><span className="strong">{q.doctorName}</span><div className="meta">{q.specialization} · Class {q.doctorClass}</div><div className="meta">{q.clinicName} — {q.address}</div></td>
                    <td>{q.lat.toFixed(4)}, {q.lng.toFixed(4)}</td>
                    <td>{q.requestedBy}<div className="meta">{q.requestedAt}</div></td>
                    <td><StatusChip status={q.integrity === 'Passed' ? 'Verified' : 'Rejected'} /></td>
                    <td>
                      {q.status === 'PENDING' ? (
                        <div className="btn-row">
                          <button type="button" className="btn btn-teal btn-sm" onClick={() => void act(q.id, true)}>Approve pin</button>
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => void act(q.id, false)}>Reject</button>
                        </div>
                      ) : <StatusChip status={q.status} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </div>
      )}
      {doctorOpen ? (
        <Modal title="Add doctor" sub="Class sets suggested visit frequency — A: 4/month, B: 2/month, C: 1/month." onClose={() => setDoctorOpen(false)}>
          <form onSubmit={submitDoctor}>
            <div className="form-grid">
              <div className="field"><label htmlFor="dName">Doctor name</label><input id="dName" placeholder="Dr. …" value={doctorForm.name} onChange={(e) => setDoctorForm({ ...doctorForm, name: e.target.value })} required /></div>
              <div className="field"><label htmlFor="dSpec">Specialization</label><input id="dSpec" value={doctorForm.specialization} onChange={(e) => setDoctorForm({ ...doctorForm, specialization: e.target.value })} required /></div>
              <div className="field"><label htmlFor="dClass">Class</label>
                <select id="dClass" value={doctorForm.doctorClass} onChange={(e) => setDoctorForm({ ...doctorForm, doctorClass: e.target.value })}>
                  <option>A</option><option>B</option><option>C</option>
                </select>
              </div>
              <div className="field"><label htmlFor="dTerritory">Territory</label><input id="dTerritory" value={doctorForm.territory} onChange={(e) => setDoctorForm({ ...doctorForm, territory: e.target.value })} /></div>
              <div className="field"><label htmlFor="dMr">Assigned MR</label>
                <select id="dMr" value={doctorForm.assignedMrId} onChange={(e) => setDoctorForm({ ...doctorForm, assignedMrId: e.target.value })}>
                  <option value="">— unassigned —</option>
                  {mrs.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Add doctor</button>
              <button type="button" className="btn btn-secondary" onClick={() => setDoctorOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}

      {clinicOpen ? (
        <Modal title="Add clinic" sub="The pin is the geofence centre — visits are verified against it. Prefer MR-pinned locations from the phone where possible." onClose={() => setClinicOpen(false)}>
          <form onSubmit={submitClinic}>
            <div className="form-grid">
              <div className="field"><label htmlFor="cDoctor">Doctor</label>
                <select id="cDoctor" value={clinicForm.doctorId} onChange={(e) => setClinicForm({ ...clinicForm, doctorId: e.target.value })} required>
                  <option value="">— choose doctor —</option>
                  {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div className="field"><label htmlFor="cName">Clinic name</label><input id="cName" value={clinicForm.name} onChange={(e) => setClinicForm({ ...clinicForm, name: e.target.value })} required /></div>
              <div className="field"><label htmlFor="cAddress">Address</label><input id="cAddress" value={clinicForm.address} onChange={(e) => setClinicForm({ ...clinicForm, address: e.target.value })} required /></div>
              <div className="field"><label htmlFor="cLat">Latitude</label><input id="cLat" type="number" step="any" min={-90} max={90} placeholder="24.8138" value={clinicForm.lat} onChange={(e) => setClinicForm({ ...clinicForm, lat: e.target.value })} required /></div>
              <div className="field"><label htmlFor="cLng">Longitude</label><input id="cLng" type="number" step="any" min={-180} max={180} placeholder="67.0359" value={clinicForm.lng} onChange={(e) => setClinicForm({ ...clinicForm, lng: e.target.value })} required /></div>
              <div className="field"><label htmlFor="cRadius">Geofence radius (m)</label><input id="cRadius" type="number" min={10} max={500} value={clinicForm.radiusM} onChange={(e) => setClinicForm({ ...clinicForm, radiusM: Number(e.target.value) })} required /></div>
              <div className="field"><label htmlFor="cHours">Visiting hours</label><input id="cHours" value={clinicForm.visitingHours} onChange={(e) => setClinicForm({ ...clinicForm, visitingHours: e.target.value })} /></div>
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary">Add clinic</button>
              <button type="button" className="btn btn-secondary" onClick={() => setClinicOpen(false)}>Cancel</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {toast ? <Toast message={toast} /> : null}
    </div>
  );
}
