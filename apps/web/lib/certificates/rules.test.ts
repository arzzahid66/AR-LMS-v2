import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  certificatesErrorKey,
  certificatesHref,
  issueBody,
  issueSchema,
  kindKey,
  revokeSchema,
  templateBody,
  templateSchema,
  verifyUrl,
} from "@/lib/certificates/rules";

const t = getT();
const STUDENT = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b";
const TEMPLATE = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5c";

describe("certificate rules", () => {
  it("menu follows view/manage only", () => {
    expect(certificatesHref(["certificates.view"])).toBe("/admin/certificates");
    expect(certificatesHref(["certificates.manage"])).toBe("/admin/certificates");
    expect(certificatesHref(["fees.view"])).toBeNull();
    expect(certificatesHref([])).toBeNull();
  });

  it("kind labels are message keys", () => {
    expect(kindKey("bonafide")).toBe("cert.kind.bonafide");
    expect(t(kindKey("leaving"))).toBe("School leaving");
  });

  it("template schema trims and bodies pass through", () => {
    const parsed = templateSchema(t).parse({
      name: " Character ",
      kind: "character",
      title: "Character Certificate",
      body: "This is to certify {student_name}",
      orientation: "landscape",
    });
    expect(templateBody(parsed).name).toBe("Character");
    expect(
      templateSchema(t).safeParse({ name: "", kind: "custom", title: "T", body: "B", orientation: "portrait" })
        .success,
    ).toBe(false);
  });

  it("issue body: empty date becomes null, reason kept", () => {
    const parsed = issueSchema(t).parse({
      template_id: TEMPLATE,
      student_id: STUDENT,
      reason: " secured 1st position ",
      issued_on: "",
    });
    expect(issueBody(parsed)).toEqual({
      template_id: TEMPLATE,
      student_id: STUDENT,
      reason: "secured 1st position",
      issued_on: null,
    });
    expect(
      issueSchema(t).safeParse({ template_id: TEMPLATE, student_id: "", reason: "", issued_on: "" }).success,
    ).toBe(false);
    expect(
      issueSchema(t).safeParse({
        template_id: TEMPLATE,
        student_id: STUDENT,
        reason: "",
        issued_on: "28/12/2026",
      }).success,
    ).toBe(false);
  });

  it("revoke needs a real reason", () => {
    expect(revokeSchema(t).safeParse({ reason: "  " }).success).toBe(false);
    expect(revokeSchema(t).parse({ reason: " mistake " }).reason).toBe("mistake");
  });

  it("refusals become plain words", () => {
    expect(certificatesErrorKey(409, "exists")).toBe("cert.err.duplicateName");
    expect(certificatesErrorKey(404, "student not found")).toBe("cert.err.notFound");
    expect(certificatesErrorKey(403, "permission denied")).toBe("cert.err.noAccess");
    expect(certificatesErrorKey(422, "unknown placeholder: {father}")).toBe("cert.err.placeholder");
    expect(certificatesErrorKey(422, "this template is switched off")).toBe("cert.err.templateOff");
    expect(certificatesErrorKey(422, "this student is inactive; no certificate")).toBe(
      "cert.err.studentInactive",
    );
    expect(certificatesErrorKey(422, "the issue date cannot be in the future")).toBe("cert.err.futureDate");
    expect(certificatesErrorKey(422, "other")).toBe("cert.err.generic");
  });

  it("verify URL carries code and school on the school origin", () => {
    expect(verifyUrl("https://al-noor.example.pk", "abc.def", "al-noor")).toBe(
      "https://al-noor.example.pk/verify/certificate?code=abc.def&school=al-noor",
    );
    expect(verifyUrl("https://al-noor.example.pk", "abc.def")).toBe(
      "https://al-noor.example.pk/verify/certificate?code=abc.def",
    );
  });
});
