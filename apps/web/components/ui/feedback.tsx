import type { ReactNode } from 'react';
import { StatusIcon } from './icon';

// Status tones. Colour is never the only signal: every alert and badge carries words, and alerts an icon.
export type Tone = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

const tint: Record<Tone, string> = {
  info: 'bg-info-tint text-info border-info/30',
  success: 'bg-success-tint text-success border-success/30',
  warning: 'bg-warning-tint text-warning border-warning/30',
  danger: 'bg-danger-tint text-danger border-danger/30',
  neutral: 'bg-muted text-ink border-line',
};

// role="alert" for errors, which are read out at once; role="status" for the rest.
export function Alert({ tone = 'danger', title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={`flex gap-3 rounded-control border p-3 text-sm ${tint[tone]}`}>
      <StatusIcon name={tone} />
      <div className="flex flex-col gap-0.5">
        {title === undefined ? null : <p className="font-semibold">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tint[tone]}`}>{children}</span>;
}

// FR-PLT-08: an organisation holds exactly one of these statuses, and its owner sees it.
export type VerificationStatus = 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended';
const statusTone: Record<VerificationStatus, Tone> = { unverified: 'neutral', pending: 'warning', verified: 'success', rejected: 'danger', suspended: 'danger' };
const statusLabel: Record<VerificationStatus, string> = { unverified: 'Unverified', pending: 'Pending', verified: 'Verified', rejected: 'Rejected', suspended: 'Suspended' };

export function VerificationBadge({ status }: { status: VerificationStatus }) {
  return (
    <Badge tone={statusTone[status]}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {statusLabel[status]}
    </Badge>
  );
}
