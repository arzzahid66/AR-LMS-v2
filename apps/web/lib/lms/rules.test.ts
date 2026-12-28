import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  canEditLesson,
  canOpenLessons,
  canWriteLessons,
  isHttpsLink,
  isTeacherScoped,
  lessonCreateBody,
  lessonErrorKey,
  lessonSchema,
  lessonUpdateBody,
  lessonsHref,
  statusParam,
} from "@/lib/lms/rules";

const t = getT();
const CLASS_A = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a01";
const MATH = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4b01";
const ME = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4d01";
const OTHER = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4d02";

const base = {
  lesson_id: "",
  class_id: CLASS_A,
  subject_id: MATH,
  sort_order: "",
  title_en: "Fractions",
  title_ur: "",
  description_en: "",
  description_ur: "",
  video_url: "https://www.youtube.com/watch?v=abc123",
  pdf_url: "",
};

describe("lms rules", () => {
  it("menu follows any of view/write/manage; write is the teacher pen or manage", () => {
    expect(lessonsHref(["lms.view"])).toBe("/admin/lessons");
    expect(lessonsHref(["lms.write"])).toBe("/admin/lessons");
    expect(lessonsHref(["lms.manage"])).toBe("/admin/lessons");
    expect(lessonsHref(["fees.view"])).toBeNull();
    expect(canOpenLessons([])).toBe(false);
    expect(canWriteLessons(["lms.write"])).toBe(true);
    expect(canWriteLessons(["lms.manage"])).toBe(true);
    expect(canWriteLessons(["lms.view"])).toBe(false);
    expect(isTeacherScoped(["lms.view", "lms.write"])).toBe(true);
    expect(isTeacherScoped(["lms.write", "lms.manage"])).toBe(false);
  });

  it("editing: office anyone's, teacher only own, archived locked for all", () => {
    const draft = { status: "draft" as const, author_id: OTHER };
    const own = { status: "published" as const, author_id: ME };
    const archived = { status: "archived" as const, author_id: ME };
    expect(canEditLesson(["lms.manage"], draft, ME)).toBe(true);
    expect(canEditLesson(["lms.write"], draft, ME)).toBe(false);
    expect(canEditLesson(["lms.write"], own, ME)).toBe(true);
    expect(canEditLesson(["lms.view"], own, ME)).toBe(false);
    expect(canEditLesson(["lms.manage"], archived, ME)).toBe(false);
    expect(canEditLesson(["lms.write"], archived, ME)).toBe(false);
  });

  it("status filter only accepts the three states", () => {
    expect(statusParam("draft")).toBe("draft");
    expect(statusParam("published")).toBe("published");
    expect(statusParam("archived")).toBe("archived");
    expect(statusParam("all")).toBeUndefined();
    expect(statusParam("bogus")).toBeUndefined();
    expect(statusParam(undefined)).toBeUndefined();
  });

  it("links must be plain https, like the API", () => {
    expect(isHttpsLink("https://www.youtube.com/watch?v=abc123")).toBe(true);
    expect(isHttpsLink("https://drive.google.com/file/d/x/view")).toBe(true);
    expect(isHttpsLink("http://www.youtube.com/watch?v=abc123")).toBe(false);
    expect(isHttpsLink("javascript:alert(1)")).toBe(false);
    expect(isHttpsLink("https://user:pass@example.com/x")).toBe(false);
    expect(isHttpsLink("https://localhost/x")).toBe(false);
    expect(isHttpsLink("https://example.com/a b")).toBe(false);
    expect(isHttpsLink("www.youtube.com/watch?v=abc123")).toBe(false);
    // Never the phone's own network, in any IP spelling; never a host a
    // browser reads differently (backslash, empty labels, bad port).
    expect(isHttpsLink("https://127.0.0.1/admin")).toBe(false);
    expect(isHttpsLink("https://0x7f.1/admin")).toBe(false);
    expect(isHttpsLink("https://0177.0.0.1/admin")).toBe(false);
    expect(isHttpsLink("https://[::1]/admin")).toBe(false);
    expect(isHttpsLink("https://youtube.com\\@evil.example/")).toBe(false);
    expect(isHttpsLink("https://.youtube.com/x")).toBe(false);
    expect(isHttpsLink("https://youtube..com/x")).toBe(false);
    expect(isHttpsLink("https://youtube.com:99999/x")).toBe(false);
    expect(isHttpsLink("https://you_tube.com/x")).toBe(false);
    expect(isHttpsLink("https://sub.youtube.com/x")).toBe(true);
    expect(isHttpsLink("")).toBe(false);
    expect(isHttpsLink(`https://example.com/${"a".repeat(2000)}`)).toBe(false);
  });

  it("a lesson needs a title and a link, in either language / either kind", () => {
    expect(lessonSchema(t).safeParse(base).success).toBe(true);
    // Urdu-only title + PDF-only link is a whole lesson.
    expect(
      lessonSchema(t).safeParse({
        ...base,
        title_en: "",
        title_ur: "کسریں",
        video_url: "",
        pdf_url: "https://drive.google.com/file/d/x/view",
      }).success,
    ).toBe(true);
    const noTitle = lessonSchema(t).safeParse({ ...base, title_en: "  " });
    expect(noTitle.success).toBe(false);
    if (!noTitle.success) {
      expect(noTitle.error.issues.map((i) => i.path[0])).toContain("title_en");
    }
    const noLink = lessonSchema(t).safeParse({ ...base, video_url: "" });
    expect(noLink.success).toBe(false);
    if (!noLink.success) {
      expect(noLink.error.issues.map((i) => i.path[0])).toContain("video_url");
    }
    expect(lessonSchema(t).safeParse({ ...base, video_url: "http://example.com/v" }).success).toBe(false);
    expect(lessonSchema(t).safeParse({ ...base, class_id: "gone" }).success).toBe(false);
  });

  it("bodies blank-to-null and keep the order on edit", () => {
    const parsed = lessonSchema(t).parse({ ...base, title_ur: "کسریں", sort_order: "3" });
    expect(lessonCreateBody(parsed)).toEqual({
      class_id: CLASS_A,
      subject_id: MATH,
      title_en: "Fractions",
      title_ur: "کسریں",
      description_en: null,
      description_ur: null,
      video_url: "https://www.youtube.com/watch?v=abc123",
      pdf_url: null,
      sort_order: 3,
    });
    expect(lessonUpdateBody(lessonSchema(t).parse(base)).sort_order).toBeNull();
  });

  it("refusals become plain words", () => {
    expect(lessonErrorKey(404, "lesson not found")).toBe("lms.err.notFound");
    expect(lessonErrorKey(403, "denied")).toBe("lms.err.noAccess");
    expect(lessonErrorKey(409, "lesson is archived")).toBe("lms.err.state");
    expect(lessonErrorKey(429, "too many")).toBe("lms.err.tooMany");
    expect(lessonErrorKey(422, "subject is not taught in this class")).toBe("lms.err.notTaught");
    expect(lessonErrorKey(422, "link must be a full https:// address")).toBe("lms.err.link");
    expect(lessonErrorKey(422, "lesson needs an English or Urdu title")).toBe("lms.err.title");
    expect(lessonErrorKey(422, "lesson needs a video link, a PDF link, or both")).toBe("lms.err.needLink");
    expect(lessonErrorKey(422, "other")).toBe("lms.err.generic");
  });
});
