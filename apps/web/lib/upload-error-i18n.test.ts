import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { getT } from "./i18n";
import { onlineErrorKey } from "./online-fees/rules";
import { schoolErrorKey } from "./school/errors";
import { uploadError } from "./students/import";
import { studentPhotoErrorKey } from "./students/photo";

// Every school-facing upload refusal (logo, background photo, online-fees
// proof, student CSV import) must reach Urdu/Roman users as specific,
// actionable wording — not the English API detail and not a generic/plain
// refusal. Each row pins detail -> key; the key must carry real Urdu + Roman
// wording. Client-side size/type checks already used these keys; this pins
// the server-side refusals (sniffed type, dimensions, cut-off) too.
const CASES: [string, string][] = [
  // logo (school settings; platform console stays English by design)
  ["logo empty", schoolErrorKey("the file is empty") ?? ""],
  ["logo too large", schoolErrorKey("the logo is too large: 512 KB at most") ?? ""],
  ["logo wrong type", schoolErrorKey("use a PNG, JPG, WebP or SVG logo") ?? ""],
  ["logo unreadable", schoolErrorKey("that image could not be read: try another file") ?? ""],
  ["svg unreadable", schoolErrorKey("that SVG could not be read: try another file") ?? ""],
  ["svg not allowed", schoolErrorKey("that SVG is not allowed: remove scripts and external references") ?? ""],
  ["logo too small", schoolErrorKey("the logo is too small: at least 16x16 px") ?? ""],
  ["logo too big px", schoolErrorKey("the logo is too big: at most 4096 px per side") ?? ""],
  ["logo complex", schoolErrorKey("the logo is too large after resizing: use a simpler image") ?? ""],
  // background photo
  ["photo too large", schoolErrorKey("the photo is too large: 8 MB at most") ?? ""],
  ["photo wrong type", schoolErrorKey("use a JPG, PNG or WebP photo") ?? ""],
  ["photo unreadable", schoolErrorKey("that photo could not be read: try another file") ?? ""],
  ["photo too small", schoolErrorKey("the photo is too small: at least 640x360 px") ?? ""],
  ["photo too big px", schoolErrorKey("the photo is too big: try a smaller HD photo") ?? ""],
  ["photo complex", schoolErrorKey("the photo is too large after compression: use a simpler photo") ?? ""],
  // interrupted uploads, any surface
  ["cut off (school)", schoolErrorKey("the upload was cut off") ?? ""],
  ["too long (school)", schoolErrorKey("the upload took too long") ?? ""],
  ["cut off (proof)", onlineErrorKey(400, "the upload was cut off")],
  ["too long (proof)", onlineErrorKey(408, "the upload took too long")],
  ["cut off (import)", uploadError(400, "the upload was cut off").key],
  ["too long (import)", uploadError(408, "the upload took too long").key],
  ["too large (import)", uploadError(413, "the upload is too large: a file can be 2 MB at most").key],
  // online-fees proof (wording only; who may read proof is untouched)
  ["proof missing", onlineErrorKey(422, "attach the payment proof (screenshot or PDF)")],
  ["proof too large", onlineErrorKey(413, "the proof file is too large: 2 MB at most")],
  ["proof wrong type", onlineErrorKey(422, "use a PNG, JPG or WebP screenshot, or a PDF receipt")],
  ["proof pdf unreadable", onlineErrorKey(422, "that PDF could not be read: try another file")],
  ["proof pdf not allowed", onlineErrorKey(422, "that PDF is not allowed: send a plain receipt PDF or a screenshot")],
  ["proof image unreadable", onlineErrorKey(422, "that image could not be read: try another file")],
  ["proof image size", onlineErrorKey(422, "that image is too small or too large to read")],
  ["proof undecodable", onlineErrorKey(422, "the proof file could not be read")],
  // student photo (R2; 503 = storage not set up, nothing saved)
  ["student photo not set up", studentPhotoErrorKey(503, "photo storage is not set up yet")],
  ["student photo unavailable", studentPhotoErrorKey(502, "photo storage unavailable")],
  ["student photo too large", studentPhotoErrorKey(413, "the photo is too large: 5 MB at most")],
  ["student photo wrong type", studentPhotoErrorKey(422, "use a JPG, PNG or WebP photo")],
  ["student photo unreadable", studentPhotoErrorKey(422, "that photo could not be read: try another file")],
  ["student photo too small", studentPhotoErrorKey(422, "the photo is too small: at least 100x100 px")],
  ["student photo too big", studentPhotoErrorKey(422, "the photo is too big: try a smaller photo")],
  ["student photo complex", studentPhotoErrorKey(422, "the photo is too large after compression: use a simpler photo")],
];

const GENERIC = new Set([
  "",
  "sch.err.generic",
  "sch.err.rejectedPlain",
  "sch.err.maybeSaved",
  "of.err.generic",
  "imp.up.failed",
]);

describe("upload refusals keep specific Urdu/Roman wording", () => {
  it.each(CASES)("%s maps to a specific translated key", (_detail, key) => {
    expect(GENERIC.has(key), key).toBe(false);
    const messageKey = key as keyof typeof en;
    expect(getT("ur")(messageKey), key).not.toBe(en[messageKey]);
    expect(getT("roman")(messageKey), key).not.toBe(en[messageKey]);
  });

  it("size wording names the limit in every language", () => {
    for (const [key, limit] of [
      ["brand.logoErrSize", "512 KB"],
      ["brand.bgErrSize", "8 MB"],
      ["of.err.proofTooLarge", "2 MB"],
      ["imp.up.tooLarge", "2 MB"],
    ] as const) {
      for (const locale of ["en", "ur", "roman"] as const) {
        expect(getT(locale)(key), `${key}/${locale}`).toContain(limit);
      }
    }
  });

  it("scall surfaces 408/413 as refusals, not 'may have saved'", () => {
    // server-only module: pin the status list in source, like i18n.test.ts.
    const source = readFileSync(join(process.cwd(), "lib", "school", "api.ts"), "utf8");
    expect(source).toContain("status === 408");
    expect(source).toContain("status === 413");
  });
});
