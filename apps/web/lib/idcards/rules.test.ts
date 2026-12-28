import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  bulkBody,
  bulkSchema,
  canManageCards,
  canScanCards,
  canViewCards,
  cardClassLine,
  idcardsErrorKey,
  idcardsHref,
  issueBody,
  issueSchema,
  manualScanSchema,
  normalizeManualCode,
  regenerateSchema,
  scanAccepted,
  scanHeadlineKey,
  uuidParam,
} from "./rules";

const t = getT();
const PERSON = "11111111-1111-4111-8111-111111111111";
const SECTION = "22222222-2222-4222-8222-222222222222";
const CLASS = "33333333-3333-4333-8333-333333333333";
const BRANCH = "44444444-4444-4444-8444-444444444444";

describe("issue form", () => {
  it("accepts a picked person with an optional expiry", () => {
    const parsed = issueSchema(t).parse({ person_type: "student", person_id: PERSON, expires_on: "" });
    expect(issueBody(parsed)).toEqual({ person_type: "student", person_id: PERSON, expires_on: null });
    const dated = issueSchema(t).parse({ person_type: "staff", person_id: PERSON, expires_on: "2027-03-31" });
    expect(issueBody(dated).expires_on).toBe("2027-03-31");
  });
  it("refuses no person, a bad type and a bad date", () => {
    expect(issueSchema(t).safeParse({ person_type: "student", person_id: "", expires_on: "" }).success).toBe(false);
    expect(issueSchema(t).safeParse({ person_type: "parent", person_id: PERSON, expires_on: "" }).success).toBe(false);
    expect(issueSchema(t).safeParse({ person_type: "student", person_id: PERSON, expires_on: "31-03-2027" }).success).toBe(false);
  });
});

describe("bulk form", () => {
  const base = { section_id: "", class_id: "", branch_id: "", expires_on: "" };
  it("maps each target to exactly one API field", () => {
    expect(bulkBody(bulkSchema(t).parse({ ...base, target: "section", section_id: SECTION }))).toEqual({
      person_type: "student",
      section_id: SECTION,
      class_id: null,
      branch_id: null,
      expires_on: null,
    });
    expect(bulkBody(bulkSchema(t).parse({ ...base, target: "class", class_id: CLASS })).person_type).toBe("student");
    const staff = bulkBody(bulkSchema(t).parse({ ...base, target: "staff", branch_id: BRANCH }));
    expect(staff).toMatchObject({ person_type: "staff", branch_id: BRANCH, section_id: null, class_id: null });
  });
  it("refuses a target with nothing picked, even if another field is filled", () => {
    expect(bulkSchema(t).safeParse({ ...base, target: "section" }).success).toBe(false);
    expect(bulkSchema(t).safeParse({ ...base, target: "staff", section_id: SECTION }).success).toBe(false);
  });
  it("drops stale picks from other targets", () => {
    const body = bulkBody(
      bulkSchema(t).parse({ target: "class", section_id: SECTION, class_id: CLASS, branch_id: BRANCH, expires_on: "" }),
    );
    expect(body).toMatchObject({ section_id: null, class_id: CLASS, branch_id: null });
  });
});

describe("regenerate / manual scan forms", () => {
  it("regenerate needs a card id; expiry may be cleared", () => {
    expect(regenerateSchema(t).safeParse({ card_id: PERSON, expires_on: "" }).success).toBe(true);
    expect(regenerateSchema(t).safeParse({ card_id: "", expires_on: "" }).success).toBe(false);
  });
  it("manual codes ignore dashes, spaces and case", () => {
    expect(normalizeManualCode(" ab2c-3def 45 ")).toBe("AB2C3DEF45");
    const ok = { branch_id: BRANCH, direction: "entry", manual_code: "ab2c-3def-45" };
    expect(manualScanSchema(t).safeParse(ok).success).toBe(true);
    expect(manualScanSchema(t).safeParse({ ...ok, manual_code: "ab2" }).success).toBe(false);
    expect(manualScanSchema(t).safeParse({ ...ok, branch_id: "" }).success).toBe(false);
  });
});

describe("scan results", () => {
  it("accepted results let the person through, refused ones do not", () => {
    for (const r of ["marked_present", "already_present", "exit_recorded", "duplicate"] as const) {
      expect(scanAccepted(r)).toBe(true);
    }
    for (const r of ["revoked", "expired", "branch_mismatch", "inactive_person", "no_enrollment"] as const) {
      expect(scanAccepted(r)).toBe(false);
    }
  });
  it("every result has a plain headline", () => {
    expect(scanHeadlineKey("marked_present")).toBe("id.scanOk.marked_present");
    expect(scanHeadlineKey("duplicate")).toBe("id.scanOk.duplicate");
    expect(scanHeadlineKey("revoked")).toBe("id.scanBad.revoked");
    expect(scanHeadlineKey("branch_mismatch")).toBe("id.scanBad.branch_mismatch");
  });
});

describe("refusal wording", () => {
  it("maps the API's refusals to plain words", () => {
    expect(idcardsErrorKey(409, "an active card already exists; regenerate it instead")).toBe("id.err.exists");
    expect(idcardsErrorKey(422, "student is not active")).toBe("id.err.inactive");
    expect(idcardsErrorKey(422, "more than 1000 people; split the batch")).toBe("id.err.bulkTooMany");
    expect(idcardsErrorKey(422, "invalid card")).toBe("id.scanInvalid");
    expect(idcardsErrorKey(429, "too many failed scans; wait a few minutes and try again")).toBe("id.err.scanRateLimited");
    expect(idcardsErrorKey(403, "feature off")).toBe("id.err.off");
    expect(idcardsErrorKey(404, "card not found")).toBe("id.err.gone");
    expect(idcardsErrorKey(422, "give exactly one of section_id or class_id")).toBe("id.err.invalid");
  });
});

describe("permissions and menu target", () => {
  it("office list with view/manage, gate screen for scan-only, else none", () => {
    expect(idcardsHref(["idcards.view", "idcards.manage", "idcards.scan"])).toBe("/admin/idcards");
    expect(idcardsHref(["idcards.manage"])).toBe("/admin/idcards");
    expect(idcardsHref(["idcards.scan"])).toBe("/admin/idcards/scan");
    expect(idcardsHref(["students.view"])).toBeNull();
    expect(canViewCards(["idcards.view"])).toBe(true);
    expect(canManageCards(["idcards.view"])).toBe(false);
    expect(canScanCards(["idcards.scan"])).toBe(true);
  });
});

describe("card lines", () => {
  it("class · section for students, staff label, no-class fallback", () => {
    const base = { person_type: "student" as const, class_name: "Class 5", section_name: "A" };
    expect(cardClassLine(base, t)).toBe("Class 5 · A");
    expect(cardClassLine({ ...base, section_name: null }, t)).toBe("Class 5");
    expect(cardClassLine({ ...base, class_name: null, section_name: null }, t)).toBe(t("id.noClass"));
    expect(cardClassLine({ person_type: "staff", class_name: null, section_name: null }, t)).toBe(t("id.staffRole"));
  });
  it("uuidParam only passes real uuids", () => {
    expect(uuidParam(PERSON)).toBe(PERSON);
    expect(uuidParam("nope")).toBeUndefined();
    expect(uuidParam(undefined)).toBeUndefined();
  });
});
