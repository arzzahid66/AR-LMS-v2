// The offline attendance save-queue (M3, flag attendance_offline). When a teacher taps Save, the sheet is
// kept in localStorage before it is sent, so it survives no connection, a reload or the app closing, and is
// sent automatically when the connection returns. One entry per owner (school + user), section and day.
// Enrollment ids and statuses only: no student names are stored on the phone. Mirrors lib/fee-desk/attempt.ts.
import type { MessageKey } from "@/messages/en";
import { isoDate, STATUSES, type Status } from "@/lib/roll-call/sheet";

export type QueueRecord = { enrollment_id: string; status: Status };
/** The statuses the loaded sheet showed when the teacher marked (null = not marked then). */
export type BaseRecord = { enrollment_id: string; status: Status | null };

export type QueueEntry = {
  v: 1;
  queue_id: string;
  section_id: string;
  /** Class and section name only (e.g. "5 - A"), so the banner can say which sheet is waiting. */
  section_label: string;
  date: string;
  records: QueueRecord[];
  base_records: BaseRecord[];
  /** When Save was pressed (ISO). */
  queued_at: string;
  attempts: number;
  state: "waiting" | "failed";
  /** Why the server refused it (state "failed" only); shown in the banner, never auto-retried. */
  error_key?: MessageKey;
};

const PREFIX = "fss.att.queue:";
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slot = (owner: string, sectionId: string, date: string) => `${PREFIX}${owner}:${sectionId}:${date}`;
const memory = new Map<string, string>(); // used when the browser refuses storage
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export function subscribeQueue(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key) ?? memory.get(key) ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

function writeRaw(key: string, raw: string) {
  try {
    localStorage.setItem(key, raw);
    memory.delete(key); // storage holds the newest copy; a stale memory copy must not resurface
  } catch {
    memory.set(key, raw);
  }
}

function removeRaw(key: string) {
  memory.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // storage refused: it was only in memory
  }
}

function ownKeys(owner: string): string[] {
  const prefix = `${PREFIX}${owner}:`;
  let keys = [...memory.keys()];
  try {
    keys = keys.concat(Object.keys(localStorage));
  } catch {
    // storage refused: only memory to look at
  }
  return [...new Set(keys)].filter((k) => k.startsWith(prefix)).sort();
}

const isStatus = (v: unknown): v is Status => typeof v === "string" && (STATUSES as readonly string[]).includes(v);

function parseRecords(value: unknown, allowNull: boolean): { enrollment_id: string; status: Status | null }[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) return null;
  const seen = new Set<string>();
  const out: { enrollment_id: string; status: Status | null }[] = [];
  for (const row of value as unknown[]) {
    const r = row as { enrollment_id?: unknown; status?: unknown } | null;
    if (!r || typeof r.enrollment_id !== "string" || !UUID_PATTERN.test(r.enrollment_id) || seen.has(r.enrollment_id)) return null;
    if (!(isStatus(r.status) || (allowNull && r.status === null))) return null;
    seen.add(r.enrollment_id);
    out.push({ enrollment_id: r.enrollment_id, status: r.status as Status | null });
  }
  return out;
}

/** A stored entry, only if every field is exactly the shape Save wrote; anything else is ignored. */
export function parseQueueEntry(raw: string | null): QueueEntry | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw) as Partial<QueueEntry> | null;
    if (!e || e.v !== 1) return null;
    if (typeof e.queue_id !== "string" || e.queue_id.length === 0 || e.queue_id.length > 100) return null;
    if (typeof e.section_id !== "string" || !UUID_PATTERN.test(e.section_id)) return null;
    if (typeof e.section_label !== "string" || e.section_label.length > 200) return null;
    if (typeof e.date !== "string" || isoDate(e.date) === undefined) return null;
    if (typeof e.queued_at !== "string" || Number.isNaN(Date.parse(e.queued_at))) return null;
    if (!Number.isInteger(e.attempts) || e.attempts! < 0) return null;
    if (e.state !== "waiting" && e.state !== "failed") return null;
    if (e.error_key !== undefined && typeof e.error_key !== "string") return null;
    const records = parseRecords(e.records, false);
    const base = parseRecords(e.base_records, true);
    if (!records || !base) return null;
    return {
      v: 1,
      queue_id: e.queue_id,
      section_id: e.section_id,
      section_label: e.section_label,
      date: e.date,
      records: records as QueueRecord[],
      base_records: base,
      queued_at: e.queued_at,
      attempts: e.attempts!,
      state: e.state,
      ...(e.error_key !== undefined ? { error_key: e.error_key } : {}),
    };
  } catch {
    return null;
  }
}

/** The stored text for one sheet (a stable snapshot for React), or null. */
export function readQueueRaw(owner: string, sectionId: string, date: string): string | null {
  return readRaw(slot(owner, sectionId, date));
}

export function readQueueEntry(owner: string, sectionId: string, date: string): QueueEntry | null {
  const entry = parseQueueEntry(readQueueRaw(owner, sectionId, date));
  return entry && entry.section_id === sectionId && entry.date === date ? entry : null;
}

/** Every entry of this owner, oldest first. Other owners' entries are never read. */
export function listQueueEntries(owner: string): QueueEntry[] {
  return ownKeys(owner)
    .map((key) => parseQueueEntry(readRaw(key)))
    .filter((e): e is QueueEntry => e !== null)
    .sort((a, b) => a.queued_at.localeCompare(b.queued_at));
}

/** All of this owner's stored text as one stable snapshot for React (parse with parseQueueSnapshot). */
export function readQueueSnapshot(owner: string): string {
  return JSON.stringify(ownKeys(owner).map((key) => readRaw(key)));
}

export function parseQueueSnapshot(snapshot: string): QueueEntry[] {
  try {
    const raws = JSON.parse(snapshot) as unknown;
    if (!Array.isArray(raws)) return [];
    return raws
      .map((raw) => parseQueueEntry(typeof raw === "string" ? raw : null))
      .filter((e): e is QueueEntry => e !== null)
      .sort((a, b) => a.queued_at.localeCompare(b.queued_at));
  } catch {
    return [];
  }
}

/** Keep (or replace) the entry for its section and day. Written before Save is sent. */
export function writeQueueEntry(owner: string, entry: QueueEntry) {
  writeRaw(slot(owner, entry.section_id, entry.date), JSON.stringify(entry));
  changed();
}

/** Removes it only if it is still the entry with this queue id: a late answer must not drop a newer one. */
export function clearQueueEntry(owner: string, sectionId: string, date: string, queueId: string) {
  if (readQueueEntry(owner, sectionId, date)?.queue_id !== queueId) return;
  removeRaw(slot(owner, sectionId, date));
  changed();
}

/** Update the stored entry in place, only while it is still the same queue id. Returns the stored entry. */
function updateQueueEntry(owner: string, entry: QueueEntry, patch: Partial<QueueEntry>): QueueEntry | null {
  const stored = readQueueEntry(owner, entry.section_id, entry.date);
  if (!stored || stored.queue_id !== entry.queue_id) return null;
  const next = { ...stored, ...patch };
  writeRaw(slot(owner, entry.section_id, entry.date), JSON.stringify(next));
  changed();
  return next;
}

/** One more send try, counted before it is made. Null when the entry is gone or was replaced. */
export function recordQueueAttempt(owner: string, entry: QueueEntry): QueueEntry | null {
  const stored = readQueueEntry(owner, entry.section_id, entry.date);
  if (!stored || stored.queue_id !== entry.queue_id) return null;
  return updateQueueEntry(owner, stored, { attempts: stored.attempts + 1 });
}

/** The server refused it: keep it for the teacher to see, stop auto-retry. */
export function markQueueFailed(owner: string, entry: QueueEntry, errorKey: MessageKey): QueueEntry | null {
  return updateQueueEntry(owner, entry, { state: "failed", error_key: errorKey });
}

/** Teacher pressed Retry on a refused sheet: waiting again, the old refusal forgotten. */
export function requeueEntry(owner: string, entry: QueueEntry): QueueEntry | null {
  const stored = readQueueEntry(owner, entry.section_id, entry.date);
  if (!stored || stored.queue_id !== entry.queue_id) return null;
  const next: QueueEntry = { ...stored, state: "waiting" };
  delete next.error_key;
  writeRaw(slot(owner, entry.section_id, entry.date), JSON.stringify(next));
  changed();
  return next;
}

export function countsByStatus(entry: QueueEntry): Record<Status, number> {
  const out: Record<Status, number> = { P: 0, A: 0, L: 0, LV: 0, HD: 0 };
  for (const r of entry.records) out[r.status]++;
  return out;
}

/** True when the queued marks are for exactly the students on the loaded sheet (restore is then safe). */
export function queueMatchesRoster(entry: QueueEntry, enrollmentIds: string[]): boolean {
  if (entry.records.length !== enrollmentIds.length) return false;
  const queued = new Set(entry.records.map((r) => r.enrollment_id));
  return enrollmentIds.every((id) => queued.has(id));
}

/** Drop this owner's entries queued more than 14 days ago (the office corrects past days, not the phone). */
export function purgeOldQueueEntries(owner: string, now: number = Date.now()) {
  let dropped = false;
  for (const key of ownKeys(owner)) {
    const entry = parseQueueEntry(readRaw(key));
    if (entry && now - Date.parse(entry.queued_at) > MAX_AGE_MS) {
      removeRaw(key);
      dropped = true;
    }
  }
  if (dropped) changed();
}

/** Is any of this user's sheets still on this phone? */
export function hasQueueEntries(owner: string): boolean {
  return listQueueEntries(owner).length > 0;
}

/** Sign-out: this user's queued sheets do not stay on the phone for the next person. */
export function clearOwnQueueEntries(owner: string) {
  const keys = ownKeys(owner);
  keys.forEach(removeRaw);
  if (keys.length > 0) changed();
}
