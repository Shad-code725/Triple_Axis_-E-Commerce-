import { DISPLAY_TIME_ZONE } from '@mercado-atlas/shared';
import { api, type ApiResult } from './api';
import type { AccountType } from './account-types';

// What the verification routes answer (DB spec 11.1, ADR 0008; apps/api/src/verification).
export type CaseStatus = 'pending' | 'needs_info' | 'approved' | 'rejected';
export type DocType = 'registration' | 'tin' | 'owner_id' | 'premises_photo' | 'authorisation_letter';
export type RequiredItem = DocType | 'shop_location';

export interface DocumentView {
  id: string;
  doc_type: DocType;
  content_type: string | null;
  size_bytes: number | null;
  scan_status: 'quarantined' | 'clean' | 'refused';
  scan_detail: string | null;
  expires_on: string | null;
  uploaded_at: string;
  checked_at: string | null;
}

export interface CaseEventView {
  action: 'submitted' | 'info_requested' | 'resubmitted' | 'approved' | 'rejected';
  reason: string | null;
  occurred_at: string;
}

export interface CaseView {
  id: string;
  organisation_id: string;
  level: 'basic' | 'full';
  status: CaseStatus;
  submitted_at: string;
  due_at: string;
  decided_at: string | null;
  decision_reason: string | null;
  missing: string[];
  documents: DocumentView[];
  events: CaseEventView[];
}

// One case as the officer works it (GET /staff/verification-cases).
export interface QueueCase extends Omit<CaseView, 'organisation_id'> {
  organisation: { id: string; legal_name: string; kind: 'business' | 'enterprise'; is_seller: boolean };
  age_seconds: number;
  time_left_seconds: number;
  overdue: boolean;
}

export interface OrganisationView {
  id: string;
  kind: 'business' | 'enterprise';
  is_seller: boolean;
  legal_name: string;
  district: string | null;
  sector: string | null;
  verification_status: 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended';
  suspended_at: string | null;
  suspension_reason: string | null;
  verification_case: { id: string; status: CaseStatus } | null;
}

// The items each account type sends, in the order of the `verification.required_documents` setting
// (migration 13). The API's `missing` list says which are still outstanding.
export const REQUIRED: Record<Exclude<AccountType, 'shopper'>, RequiredItem[]> = {
  seller: ['registration', 'tin', 'owner_id', 'premises_photo', 'shop_location'],
  enterprise: ['registration', 'tin', 'owner_id', 'authorisation_letter'],
  business_buyer: ['registration', 'tin'],
};

// The same words as the account choice (lib/account-types.ts).
export function itemLabel(item: string, type: AccountType): string {
  const labels: Record<RequiredItem, string> = {
    registration: 'Business registration certificate',
    tin: 'TIN certificate',
    owner_id: type === 'enterprise' ? "Authorised signatory's ID" : "Owner's ID",
    premises_photo: 'Photo of your premises',
    authorisation_letter: 'Authorisation letter',
    shop_location: "Your shop's district and sector",
  };
  return labels[item as RequiredItem] ?? item;
}

export const CASE_EVENT_TEXT: Record<CaseEventView['action'], string> = {
  submitted: 'Sent for checking',
  info_requested: 'More information asked for',
  resubmitted: 'Sent back for checking',
  approved: 'Approved',
  rejected: 'Rejected',
};

// The files the checks accept (apps/api/src/documents: PDF, JPEG or PNG, 10 MB unless configured otherwise).
export const ACCEPTED_FILES = 'application/pdf,image/jpeg,image/png';
const CONTENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

interface UploadTicket {
  storage_key: string;
  upload_url: string;
  method: 'PUT';
  headers: Record<string, string>;
}

// Sends one file: a signed URL from POST /uploads, the file straight to quarantine storage, then the
// upload attached to the case. The platform checks it afterwards; until then it is quarantined.
export async function sendDocument(file: File, caseId: string, docType: DocType, org: string, csrf: string | undefined): Promise<ApiResult<DocumentView>> {
  const type = CONTENT_TYPES.find((t) => t === file.type);
  if (type === undefined) {
    return { ok: false, problem: { status: 0, code: 'validation_failed', detail: 'Choose a PDF, JPEG or PNG file.', errors: [], retryAfterSeconds: null } };
  }
  const ticket = await api<UploadTicket>('POST', 'uploads', { purpose: 'verification_document', content_type: type, size_bytes: file.size }, csrf);
  if (!ticket.ok) return ticket;
  const stored = await fetch(ticket.data.upload_url, { method: 'PUT', headers: ticket.data.headers, body: file }).then(
    (res) => res.ok,
    () => false,
  );
  if (!stored) {
    return { ok: false, problem: { status: 0, code: 'upload_failed', detail: 'The file did not reach us. Check your connection and send it again.', errors: [], retryAfterSeconds: null } };
  }
  return api<DocumentView>('POST', `verification-cases/${caseId}/documents`, { doc_type: docType, storage_key: ticket.data.storage_key, sha256: await sha256(file) }, csrf, org);
}

// "3 h 20 min", "2 days 4 h": how long a case has waited or has left.
export function duration(seconds: number): string {
  const s = Math.abs(seconds);
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3_600);
  const minutes = Math.floor((s % 3_600) / 60);
  if (days > 0) return `${days} day${days === 1 ? '' : 's'}${hours > 0 ? ` ${hours} h` : ''}`;
  if (hours > 0) return `${hours} h${minutes > 0 ? ` ${minutes} min` : ''}`;
  return `${minutes} min`;
}

// Dates are shown in Kigali time.
export function kigaliTime(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: DISPLAY_TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}
