import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOwnQueueEntries,
  clearQueueEntry,
  countsByStatus,
  hasQueueEntries,
  listQueueEntries,
  markQueueFailed,
  parseQueueEntry,
  parseQueueSnapshot,
  purgeOldQueueEntries,
  queueMatchesRoster,
  readQueueEntry,
  readQueueSnapshot,
  recordQueueAttempt,
  requeueEntry,
  subscribeQueue,
  writeQueueEntry,
  type QueueEntry,
} from "./offline";

const id = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
const entry = (over: Partial<QueueEntry> = {}): QueueEntry => ({
  v: 1,
  queue_id: "q1",
  section_id: id(9),
  section_label: "5 - A",
  date: "2026-12-26",
  records: [
    { enrollment_id: id(1), status: "P" },
    { enrollment_id: id(2), status: "A" },
    { enrollment_id: id(3), status: "P" },
  ],
  base_records: [
    { enrollment_id: id(1), status: null },
    { enrollment_id: id(2), status: "P" },
    { enrollment_id: id(3), status: null },
  ],
  queued_at: "2026-12-26T04:00:00.000Z",
  attempts: 0,
  state: "waiting",
  ...over,
});

describe("offline attendance queue", () => {
  beforeEach(() => {
    const data: Record<string, string> = {};
    const storage = {
      getItem: (k: string) => data[k] ?? null,
      setItem(k: string, v: string) {
        Object.defineProperty(storage, k, { value: v, enumerable: true, configurable: true });
        data[k] = v;
      },
      removeItem(k: string) {
        delete (storage as Record<string, unknown>)[k];
        delete data[k];
      },
    };
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => {
    clearOwnQueueEntries("a:u1");
    clearOwnQueueEntries("a:u2");
    clearOwnQueueEntries("b:u1");
    vi.unstubAllGlobals();
  });

  it("gives back the exact sheet, only to the same school and user, with no names stored", () => {
    writeQueueEntry("a:u1", entry());
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")).toEqual(entry());
    expect(readQueueEntry("a:u2", id(9), "2026-12-26")).toBeNull();
    expect(readQueueEntry("b:u1", id(9), "2026-12-26")).toBeNull();
    expect(listQueueEntries("a:u2")).toEqual([]);
    expect(hasQueueEntries("a:u1")).toBe(true);
    expect(hasQueueEntries("a:u2")).toBe(false);
    const raw = localStorage.getItem(`fss.att.queue:a:u1:${id(9)}:2026-12-26`)!;
    expect(raw).not.toContain("name");
  });

  it("replaces the entry for the same section and day, and a late answer cannot clear the newer one", () => {
    writeQueueEntry("a:u1", entry());
    writeQueueEntry("a:u1", entry({ queue_id: "q2", attempts: 2 }));
    expect(listQueueEntries("a:u1")).toHaveLength(1);
    clearQueueEntry("a:u1", id(9), "2026-12-26", "q1");
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")?.queue_id).toBe("q2");
    clearQueueEntry("a:u1", id(9), "2026-12-26", "q2");
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")).toBeNull();
  });

  it("counts attempts, marks refused sheets failed, and requeues on retry", () => {
    writeQueueEntry("a:u1", entry());
    expect(recordQueueAttempt("a:u1", entry())?.attempts).toBe(1);
    expect(recordQueueAttempt("a:u1", entry({ queue_id: "other" }))).toBeNull();
    const failed = markQueueFailed("a:u1", entry(), "rc.err.changedSince");
    expect(failed).toMatchObject({ state: "failed", error_key: "rc.err.changedSince", attempts: 1 });
    const again = requeueEntry("a:u1", entry());
    expect(again?.state).toBe("waiting");
    expect(again?.error_key).toBeUndefined();
  });

  it("counts marks by status and matches only the exact roster", () => {
    expect(countsByStatus(entry())).toEqual({ P: 2, A: 1, L: 0, LV: 0, HD: 0 });
    expect(queueMatchesRoster(entry(), [id(3), id(1), id(2)])).toBe(true);
    expect(queueMatchesRoster(entry(), [id(1), id(2)])).toBe(false);
    expect(queueMatchesRoster(entry(), [id(1), id(2), id(4)])).toBe(false);
  });

  it("purges own entries older than 14 days and leaves other owners alone", () => {
    const now = Date.parse("2026-12-26T04:00:00.000Z");
    writeQueueEntry("a:u1", entry({ queued_at: "2026-12-11T04:00:00.000Z" })); // 15 days
    writeQueueEntry("a:u1", entry({ section_id: id(8), queued_at: "2026-12-20T04:00:00.000Z" }));
    writeQueueEntry("a:u2", entry({ queued_at: "2026-12-01T04:00:00.000Z" }));
    purgeOldQueueEntries("a:u1", now);
    expect(listQueueEntries("a:u1").map((e) => e.section_id)).toEqual([id(8)]);
    expect(listQueueEntries("a:u2")).toHaveLength(1);
  });

  it("sign-out clears only the owner's entries", () => {
    writeQueueEntry("a:u1", entry());
    writeQueueEntry("a:u2", entry());
    localStorage.setItem("other", "1");
    clearOwnQueueEntries("a:u1");
    expect(hasQueueEntries("a:u1")).toBe(false);
    expect(hasQueueEntries("a:u2")).toBe(true);
    expect(localStorage.getItem("other")).toBe("1");
  });

  it("snapshot is stable text that parses back to the same entries, oldest first", () => {
    writeQueueEntry("a:u1", entry({ section_id: id(8), queued_at: "2026-12-26T05:00:00.000Z" }));
    writeQueueEntry("a:u1", entry());
    const snap = readQueueSnapshot("a:u1");
    expect(readQueueSnapshot("a:u1")).toBe(snap);
    expect(parseQueueSnapshot(snap).map((e) => e.section_id)).toEqual([id(9), id(8)]);
    expect(parseQueueSnapshot("[]")).toEqual([]);
    expect(parseQueueSnapshot("junk")).toEqual([]);
  });

  it("notifies subscribers on write and clear", () => {
    const seen = vi.fn();
    const off = subscribeQueue(seen);
    writeQueueEntry("a:u1", entry());
    clearQueueEntry("a:u1", id(9), "2026-12-26", "q1");
    off();
    writeQueueEntry("a:u1", entry());
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("survives a browser that refuses storage", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    writeQueueEntry("a:u1", entry());
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")).toEqual(entry());
    expect(listQueueEntries("a:u1")).toHaveLength(1);
    clearQueueEntry("a:u1", id(9), "2026-12-26", "q1");
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")).toBeNull();
  });

  it("ignores stored text that is not a queue entry", () => {
    const bad: unknown[] = [
      "",
      "x",
      "null",
      { ...entry(), v: 2 },
      { ...entry(), section_id: "x" },
      { ...entry(), date: "2026-02-30" },
      { ...entry(), queued_at: "yesterday" },
      { ...entry(), attempts: -1 },
      { ...entry(), state: "sent" },
      { ...entry(), records: [] },
      { ...entry(), records: [{ enrollment_id: id(1), status: "X" }] },
      { ...entry(), records: [{ enrollment_id: id(1), status: null }] },
      { ...entry(), base_records: [{ enrollment_id: id(1), status: "X" }] },
      {
        ...entry(),
        records: [
          { enrollment_id: id(1), status: "P" },
          { enrollment_id: id(1), status: "A" },
        ],
      },
    ];
    for (const b of bad) {
      expect(parseQueueEntry(typeof b === "string" ? b : JSON.stringify(b)), JSON.stringify(b)).toBeNull();
    }
    // A tampered entry under the right key but for another section is not read as this sheet.
    localStorage.setItem(`fss.att.queue:a:u1:${id(9)}:2026-12-26`, JSON.stringify(entry({ section_id: id(7) })));
    expect(readQueueEntry("a:u1", id(9), "2026-12-26")).toBeNull();
  });
});
