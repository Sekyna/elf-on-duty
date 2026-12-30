export const DOC_TYPES = ["receipt", "warranty", "invoice", "utility_bill", "insurance", "rental_agreement", "subscription", "other"] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DATE_KEYS = ["purchase_date", "payment_due_date", "return_deadline", "warranty_start_date", "warranty_expiry", "renewal_date", "contract_end_date"] as const;
export const NUMBER_KEYS = ["amount", "return_window_days", "warranty_months"] as const;
export const TEXT_KEYS = ["merchant", "product", "serial_number", "reference_number", "currency", "spend_category", "contact_email", "contact_phone", "contact_website", "terms"] as const;
export const FIELD_KEYS = [...DATE_KEYS, ...NUMBER_KEYS, ...TEXT_KEYS] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export const FIELD_LABELS: Record<FieldKey, string> = {
  purchase_date: "purchase date", payment_due_date: "payment due date", return_deadline: "return deadline",
  warranty_start_date: "warranty start", warranty_expiry: "warranty expiry", renewal_date: "renewal date",
  contract_end_date: "contract end", amount: "amount", return_window_days: "return window (days)",
  warranty_months: "warranty length (months)", merchant: "merchant or issuer", product: "product or service",
  serial_number: "serial number", reference_number: "reference number", currency: "currency",
  spend_category: "spending category", contact_email: "contact email", contact_phone: "contact phone",
  contact_website: "contact website", terms: "important terms",
};

export const DEADLINE_TYPES = ["return_window", "warranty_expiry", "bill_payment", "subscription_renewal", "insurance_renewal", "contract_expiration", "custom"] as const;
export type DeadlineType = (typeof DEADLINE_TYPES)[number];

export interface User {
  id: string; kind: "owner" | "member" | "demo"; name: string; passphrase_hash: string | null; timezone: string;
  username: string | null; recovery_email: string | null;
  created_at: string; last_seen_at: string | null; away_since: string | null;
  briefing: string | null; briefing_hash: string | null; briefing_at: string | null;
}
export interface Prefs {
  user_id: string; email: string | null; email_enabled: number; offsets: string; attach_documents: number;
  muted_types: string; schedule: "quarter" | "hourly" | "six_hours" | "daily"; schedule_hour: number; schedule_minute: number; schedule_paused: number;
}
export interface Doc {
  read_by_backup: number;
  id: string; user_id: string; title: string; original_name: string; mime: string; size: number; sha256: string; file: string;
  source: "upload" | "box" | "sample" | "demo"; status: "queued" | "processing" | "ready" | "failed";
  error: string | null; attempts: number; claimed_at: string | null; doc_type: DocType; summary: string | null;
  body_text: string | null; unclear: string; box_file_id: string | null; box_state: string; box_error: string | null;
  created_at: string; processed_at: string | null;
}
export interface Field {
  document_id: string; key: FieldKey; value: string | null; status: "ok" | "uncertain" | "confirmed";
  source: "ai" | "user" | "demo"; confidence: string | null; evidence: string | null; note: string | null; updated_at: string;
}
export interface Deadline {
  id: string; user_id: string; document_id: string | null; type: DeadlineType; title: string; due_date: string;
  basis: "stated" | "calculated" | "confirmed" | "manual"; explanation: string; needs_confirmation: number;
  status: "open" | "completed" | "dismissed"; completed_at: string | null; created_at: string; updated_at: string;
}
export interface Action {
  id: string; user_id: string; kind: string; status: string; to_email: string | null; subject: string; body: string;
  document_ids: string; error: string | null; provider_id: string | null; created_at: string; updated_at: string; approved_at: string | null;
  /** Set when the email belongs to a case; reply_to_id is the message it answers. */
  case_id: string | null; reply_to_id: string | null;
}
