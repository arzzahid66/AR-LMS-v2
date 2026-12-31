import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EnrollmentLine } from "./bits";

describe("EnrollmentLine", () => {
  it("isolates class-section and roll with a literal separator, no logical margin", () => {
    // Regression: ms-2 on the roll span is margin-right in an RTL (Urdu) page,
    // so "Grade 5 - A" + "Roll 1" rendered as "Grade 5 - ARoll 1".
    const html = renderToString(
      createElement(EnrollmentLine, { className: "Grade 5", sectionName: "A", rollLabel: "Roll 1" }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("<bdi>Grade 5 - A</bdi>");
    expect(html).toContain(" · <bdi>Roll 1</bdi>");
    expect(html).not.toContain("ms-");
    expect(html).not.toContain("ARoll");
  });

  it("keeps an Urdu roll label isolated the same way", () => {
    const html = renderToString(
      createElement(EnrollmentLine, { className: "Grade 5", sectionName: "A", rollLabel: "رول 1" }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("<bdi>Grade 5 - A</bdi>");
    expect(html).toContain(" · <bdi>رول 1</bdi>");
  });

  it("shows no separator when there is no roll number", () => {
    const html = renderToString(
      createElement(EnrollmentLine, { className: "Grade 5", sectionName: "A", rollLabel: null }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("<bdi>Grade 5 - A</bdi>");
    expect(html).not.toContain("·");
  });
});
