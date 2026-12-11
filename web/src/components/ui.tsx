import type { ReactNode } from 'react';
import type { VisitStatus } from '../types';

const chipClass: Record<string, string> = {
  Verified: 'chip-green', Flagged: 'chip-amber', Rejected: 'chip-red',
  Provisional: 'chip-blue', Planned: 'chip-slate', 'In Progress': 'chip-teal',
  Missed: 'chip-outline-red', Cancelled: 'chip-grey',
  ACTIVE: 'chip-green', SUSPENDED: 'chip-red', PENDING: 'chip-amber',
  APPROVED: 'chip-green', REJECTED: 'chip-red', Approved: 'chip-green',
  Draft: 'chip-slate', Submitted: 'chip-blue', Active: 'chip-teal', Completed: 'chip-green',
  Present: 'chip-green', Late: 'chip-amber', 'Early departure': 'chip-amber',
  Absent: 'chip-red', 'On leave': 'chip-blue', 'Auto-closed': 'chip-grey',
  'On duty': 'chip-teal', 'Not started': 'chip-slate', 'Off duty': 'chip-grey',
};

export function StatusChip({ status }: { status: string }): JSX.Element {
  return <span className={`chip ${chipClass[status] ?? 'chip-grey'}`}>{status}</span>;
}

export function KpiCard({ label, value, delta, hero }: { label: string; value: string; delta?: ReactNode; hero?: boolean }): JSX.Element {
  return (
    <div className={`card${hero ? ' hero' : ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {delta ? <div className="kpi-delta">{delta}</div> : null}
    </div>
  );
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }): JSX.Element {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub ? <p>{sub}</p> : null}
      </div>
      {actions ? <div className="btn-row">{actions}</div> : null}
    </div>
  );
}

export function LoadingSkeleton({ rows = 5 }: { rows?: number }): JSX.Element {
  return (
    <div className="card" aria-label="Loading" role="status">
      <div className="skeleton" style={{ height: 20, width: '30%', marginBottom: 16 }} />
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton" style={{ height: 36, marginBottom: 10 }} />
      ))}
    </div>
  );
}

export function EmptyState({ icon = '—', title, body, action }: { icon?: string; title: string; body: string; action?: ReactNode }): JSX.Element {
  return (
    <div className="card"><div className="empty">
      <div className="empty-ico" aria-hidden="true">{icon}</div>
      <h3>{title}</h3>
      <p style={{ margin: '0 0 16px' }}>{body}</p>
      {action}
    </div></div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }): JSX.Element {
  return (
    <div className="error-box" role="alert">
      <span><strong>Something went wrong.</strong> {message}</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Retry</button>
    </div>
  );
}

export function Modal({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: ReactNode }): JSX.Element {
  return (
    <div className="modal-wrap" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div><h2>{title}</h2>{sub ? <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 13 }}>{sub}</p> : null}</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} aria-label="Close">Close</button>
        </div>
        <div style={{ marginTop: 16 }}>{children}</div>
      </div>
    </div>
  );
}

export function Drawer({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: ReactNode }): JSX.Element {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div><h2>{title}</h2>{sub ? <p style={{ margin: '4px 0 0', color: 'var(--muted)', fontSize: 13 }}>{sub}</p> : null}</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} aria-label="Close">Close</button>
        </div>
        <div style={{ marginTop: 8 }}>{children}</div>
      </div>
    </div>
  );
}

export function Toast({ message }: { message: string }): JSX.Element {
  return <div className="toast" role="status">{message}</div>;
}

export function visitChip(status: VisitStatus): JSX.Element {
  return <StatusChip status={status} />;
}

/** Download a CSV string as a file. */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
