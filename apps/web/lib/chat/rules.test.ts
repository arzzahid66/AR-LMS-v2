import { describe, expect, it } from "vitest";
import {
  badgeText,
  chatErrorKey,
  chatHref,
  cleanMessage,
  cleanReason,
  groupMessagesByDay,
  olderBeforeSeq,
  safeChatPath,
  settingsBody,
  shortTime,
  sortContacts,
  unreadTotal,
  type ChatContact,
  type ChatMessage,
} from "./rules";

const contact = (partial: Partial<ChatContact>): ChatContact => ({
  conversation_id: null,
  counterparty_type: "teacher",
  is_class_teacher: false,
  name: "Teacher",
  role_label: "Teacher",
  staff_id: "00000000-0000-4000-8000-000000000001",
  subjects: [],
  unread_count: 0,
  ...partial,
});

const message = (seq: number, created_at: string): ChatMessage => ({
  body: `m${seq}`,
  conversation_id: "00000000-0000-4000-8000-000000000002",
  created_at,
  id: `00000000-0000-4000-8000-0000000000${String(seq).padStart(2, "0")}`,
  quiet: false,
  read_by_other: false,
  sender_kind: "parent",
  sender_name: "Parent",
  sender_user_id: "00000000-0000-4000-8000-000000000003",
  seq,
});

describe("chatHref", () => {
  it("office first, then moderation, then own inbox, else no menu", () => {
    expect(chatHref(["chat.view", "chat.manage", "chat.moderate"])).toBe("/admin/chat");
    // Manage-only / moderate-only custom roles land on their surface (S6).
    expect(chatHref(["chat.manage"])).toBe("/admin/chat");
    expect(chatHref(["chat.moderate"])).toBe("/admin/chat/moderation");
    expect(chatHref(["chat.view", "chat.moderate"])).toBe("/admin/chat/moderation");
    expect(chatHref(["chat.view"])).toBe("/admin/my-chat");
    expect(chatHref(["fees.view"])).toBeNull();
    expect(chatHref([])).toBeNull();
  });
});

describe("cleanMessage / cleanReason", () => {
  it("trims and enforces the text-only limits", () => {
    expect(cleanMessage("  Assalamualaikum  ")).toBe("Assalamualaikum");
    expect(cleanMessage("   ")).toBeNull();
    expect(cleanMessage("a".repeat(2000))).toHaveLength(2000);
    expect(cleanMessage("a".repeat(2001))).toBeNull();
    expect(cleanMessage("bad\0body")).toBeNull();
    expect(cleanReason(" rude ")).toBe("rude");
    expect(cleanReason("")).toBeNull();
    expect(cleanReason("a".repeat(1001))).toBeNull();
  });
});

describe("unread badge", () => {
  it("sums and caps", () => {
    expect(unreadTotal([{ unread_count: 2 }, { unread_count: 3 }, { unread_count: -1 }])).toBe(5);
    expect(badgeText(0)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(150)).toBe("99+");
  });
});

describe("sortContacts", () => {
  it("class teacher, subject teachers by name, office last", () => {
    const sorted = sortContacts([
      contact({ name: "Office", counterparty_type: "office", staff_id: null }),
      contact({ name: "Zara", subjects: ["Urdu"] }),
      contact({ name: "Ali", is_class_teacher: true }),
      contact({ name: "Bilal", subjects: ["Maths"] }),
    ]);
    expect(sorted.map((c) => c.name)).toEqual(["Ali", "Bilal", "Zara", "Office"]);
  });
});

describe("groupMessagesByDay / olderBeforeSeq", () => {
  it("groups by school-time day (Asia/Karachi)", () => {
    // 20:00 UTC = 01:00 next day in Karachi.
    const groups = groupMessagesByDay([
      message(1, "2026-12-28T10:00:00Z"),
      message(2, "2026-12-28T20:00:00Z"),
      message(3, "2026-12-28T21:00:00Z"),
    ]);
    expect(groups.map((g) => [g.day, g.items.length])).toEqual([
      ["2026-12-28", 1],
      ["2026-12-29", 2],
    ]);
  });
  it("offers older only on a full page that is not the thread start", () => {
    const page = Array.from({ length: 50 }, (_, i) => message(i + 11, "2026-12-28T10:00:00Z"));
    expect(olderBeforeSeq(page, 50)).toBe(11);
    expect(olderBeforeSeq(page.slice(0, 49), 50)).toBeNull();
    expect(olderBeforeSeq(Array.from({ length: 50 }, (_, i) => message(i + 1, "2026-12-28T10:00:00Z")), 50)).toBeNull();
    expect(olderBeforeSeq([], 50)).toBeNull();
  });
});

describe("settingsBody", () => {
  it("accepts ISO days and a sane window", () => {
    expect(settingsBody(["6", "1", "1", "9"], "08:00", "16:00", true)).toEqual({
      office_days: [1, 6],
      office_start: "08:00",
      office_end: "16:00",
      quiet_enabled: true,
    });
  });
  it("rejects no day, bad times and end before start", () => {
    expect(settingsBody([], "08:00", "16:00", true)).toBeNull();
    expect(settingsBody(["1"], "8:00", "16:00", true)).toBeNull();
    expect(settingsBody(["1"], "16:00", "08:00", true)).toBeNull();
    expect(settingsBody(["1"], "08:00", "08:00", false)).toBeNull();
  });
  it("shortTime trims seconds", () => {
    expect(shortTime("08:00:00")).toBe("08:00");
  });
});

describe("chatErrorKey / safeChatPath", () => {
  it("maps refusals", () => {
    expect(chatErrorKey(409)).toBe("chat.err.blocked");
    expect(chatErrorKey(429)).toBe("chat.err.rate");
    expect(chatErrorKey(404)).toBe("chat.err.gone");
    expect(chatErrorKey(403)).toBe("chat.err.noAccess");
    expect(chatErrorKey(422)).toBe("chat.err.generic");
  });
  it("only same-area chat paths", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(safeChatPath("/parent/chat")).toBe("/parent/chat");
    expect(safeChatPath(`/teacher/chat/${id}`)).toBe(`/teacher/chat/${id}`);
    expect(safeChatPath(`/parent/chat/${id}?child=${id}`)).toBe(`/parent/chat/${id}?child=${id}`);
    expect(safeChatPath("https://evil.example/parent/chat")).toBeNull();
    expect(safeChatPath("/admin/settings")).toBeNull();
    expect(safeChatPath("/parent/chat/../../admin")).toBeNull();
  });
});
