import { describe, expect, it, vi } from "vitest";

// flags.ts reads enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { announcementsEnabled } from "./flags";
import {
  announcementBody,
  announcementErrorKey,
  announcementSchema,
  audienceLabel,
  formAudienceOf,
  groupByDay,
  publishAtIso,
  publishAtLocal,
  type Announcement,
  type AnnouncementForm,
} from "./rules";
import { getT } from "@/lib/i18n";
import type { ShellTenant } from "@/lib/tenant-map";

const t = getT();
const item = (over: Partial<Announcement>): Announcement => ({
  id: "00000000-0000-4000-8000-000000000001",
  title: "Notice",
  body: "Body",
  audience_type: "all",
  branch_id: null,
  branch_name: null,
  class_id: null,
  class_name: null,
  section_id: null,
  section_name: null,
  audience_role: null,
  publish_at: "2026-12-27T04:00:00Z",
  is_published: true,
  created_at: "2026-12-27T04:00:00Z",
  updated_at: "2026-12-27T04:00:00Z",
  ...over,
});

describe("announcementsEnabled", () => {
  const school = (flags: string[], moduleOn: boolean) =>
    ({
      feature_flags: flags,
      modules: [{ module_key: "announcements", enabled: moduleOn }],
    }) as unknown as ShellTenant;
  it("needs the flag and the module", () => {
    expect(announcementsEnabled(school(["announcements"], true))).toBe(true);
    expect(announcementsEnabled(school([], true))).toBe(false);
    expect(announcementsEnabled(school(["announcements"], false))).toBe(false);
    expect(announcementsEnabled(school([], false))).toBe(false);
  });
});

describe("audienceLabel", () => {
  it("names each audience", () => {
    expect(audienceLabel(t, item({}))).toBe("Whole school");
    expect(audienceLabel(t, item({ branch_id: "b", branch_name: "Main Campus" }))).toBe("Main Campus only");
    expect(audienceLabel(t, item({ audience_type: "class", class_id: "c", class_name: "5" }))).toBe("Class 5");
    expect(
      audienceLabel(t, item({ audience_type: "section", class_id: "c", class_name: "5", section_id: "s", section_name: "A" })),
    ).toBe("Class 5 - A");
    expect(audienceLabel(t, item({ audience_type: "role", audience_role: "parent" }))).toBe("Parents");
    expect(audienceLabel(t, item({ audience_type: "role", audience_role: "teacher", branch_id: "b", branch_name: "Main" }))).toBe(
      "Teachers · Main",
    );
    expect(
      audienceLabel(t, item({ audience_type: "role", audience_role: "front_desk" }), new Map([["front_desk", "Front Desk"]])),
    ).toBe("Front Desk");
  });

  it("maps back to the form audience", () => {
    expect(formAudienceOf(item({}))).toBe("school");
    expect(formAudienceOf(item({ branch_id: "b" }))).toBe("branch");
    expect(formAudienceOf(item({ audience_type: "section" }))).toBe("section");
  });
});

describe("publish time conversion (school time)", () => {
  it("reads datetime-local as Asia/Karachi", () => {
    expect(publishAtIso("2026-12-28T09:00")).toBe("2026-12-28T04:00:00.000Z");
    expect(publishAtIso("2026-12-28T09:00:30")).toBe("2026-12-28T04:00:30.000Z");
    expect(publishAtIso("")).toBeNull();
    expect(publishAtIso("28/12/2026")).toBeNull();
  });
  it("pre-fills the edit form in school time and round-trips", () => {
    expect(publishAtLocal("2026-12-28T04:00:00Z")).toBe("2026-12-28T09:00");
    expect(publishAtIso(publishAtLocal("2027-01-01T19:30:00Z"))).toBe("2027-01-01T19:30:00.000Z");
  });
});

describe("groupByDay", () => {
  it("groups by the Karachi publish day, order kept", () => {
    const groups = groupByDay([
      { publish_at: "2026-12-27T20:00:00Z" }, // 28 Dec 01:00 PKT
      { publish_at: "2026-12-27T10:00:00Z" }, // 27 Dec 15:00 PKT
      { publish_at: "2026-12-27T04:00:00Z" },
    ]);
    expect(groups.map((g) => [g.day, g.items.length])).toEqual([
      ["2026-12-28", 1],
      ["2026-12-27", 2],
    ]);
  });
});

const form = (over: Partial<AnnouncementForm>): AnnouncementForm => ({
  title: "  Holiday  ",
  body: " School is closed. ",
  audience: "school",
  branch_id: "",
  class_id: "",
  section_id: "",
  audience_role: "",
  publish_mode: "now",
  publish_at: "",
  ...over,
});

describe("announcementSchema + body", () => {
  const schema = announcementSchema(t);
  it("trims and sends only the chosen target", () => {
    const parsed = schema.parse(form({ audience: "section", class_id: "c1", section_id: "s1", branch_id: "b1" }));
    expect(announcementBody(parsed, new Date("2026-12-27T04:00:00Z"))).toEqual({
      title: "Holiday",
      body: "School is closed.",
      audience_type: "section",
      branch_id: null,
      class_id: null,
      section_id: "s1",
      audience_role: null,
      publish_at: "2026-12-27T04:00:00.000Z",
    });
  });
  it("branch and role bodies carry the branch, school does not", () => {
    expect(announcementBody(schema.parse(form({ audience: "branch", branch_id: "b1" })))).toMatchObject({
      audience_type: "all",
      branch_id: "b1",
    });
    expect(announcementBody(schema.parse(form({ audience: "role", audience_role: "parent" })))).toMatchObject({
      audience_type: "role",
      audience_role: "parent",
      branch_id: null,
    });
    expect(announcementBody(schema.parse(form({})))).toMatchObject({ audience_type: "all", branch_id: null });
  });
  it("keep sends no publish time; later converts school time", () => {
    expect(announcementBody(schema.parse(form({ publish_mode: "keep" })))).toMatchObject({ publish_at: null });
    expect(announcementBody(schema.parse(form({ publish_mode: "later", publish_at: "2026-12-28T09:00" })))).toMatchObject({
      publish_at: "2026-12-28T04:00:00.000Z",
    });
  });
  it("refuses a missing target, empty text and a bad schedule", () => {
    expect(schema.safeParse(form({ audience: "class" })).success).toBe(false);
    expect(schema.safeParse(form({ audience: "role" })).success).toBe(false);
    expect(schema.safeParse(form({ title: " " })).success).toBe(false);
    expect(schema.safeParse(form({ body: "x".repeat(5001) })).success).toBe(false);
    expect(schema.safeParse(form({ publish_mode: "later", publish_at: "" })).success).toBe(false);
  });
});

describe("announcementErrorKey", () => {
  it("maps refusals to plain words", () => {
    expect(announcementErrorKey(403, "only an all-branches manager can post a school-wide announcement")).toBe("ann.err.schoolWide");
    expect(announcementErrorKey(403, "feature is not enabled")).toBe("ann.err.off");
    expect(announcementErrorKey(404, "class not found")).toBe("ann.err.targetGone");
    expect(announcementErrorKey(422, "audience_role is not a role in this school")).toBe("ann.err.roleGone");
    expect(announcementErrorKey(422, "title: too long")).toBe("sch.err.generic");
  });
});
