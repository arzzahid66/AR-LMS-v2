import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";
import { PHOTO_MAX_BYTES, photoFileError, studentPhotoErrorKey, studentPhotoUrl } from "./photo";

describe("student photo picker rules", () => {
  it("accepts a normal JPG/PNG/WebP under 5 MB", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"])
      expect(photoFileError({ size: PHOTO_MAX_BYTES, type })).toBeNull();
  });
  it("refuses no file, empty, oversize and wrong type in plain words", () => {
    expect(photoFileError(null)).toBe("acd.photo.errPick");
    expect(photoFileError({ size: 0, type: "image/jpeg" })).toBe("acd.photo.errEmpty");
    expect(photoFileError({ size: PHOTO_MAX_BYTES + 1, type: "image/jpeg" })).toBe("acd.photo.errSize");
    expect(photoFileError({ size: 10, type: "image/gif" })).toBe("acd.photo.errType");
    expect(photoFileError({ size: 10, type: "application/pdf" })).toBe("acd.photo.errType");
  });
  it("photo bytes come from the same-origin proxy route", () => {
    expect(studentPhotoUrl("abc")).toBe("/admin/students/abc/photo");
  });
});

describe("student photo API refusals", () => {
  it("503 (R2 not set up) says storage is not set up, never 'may have saved'", () => {
    expect(studentPhotoErrorKey(503, "photo storage is not set up yet")).toBe("acd.photo.errNotSetUp");
    expect(studentPhotoErrorKey(503, "")).toBe("acd.photo.errNotSetUp");
  });
  it("502 / no answer says try again", () => {
    expect(studentPhotoErrorKey(502, "photo storage unavailable")).toBe("acd.photo.errUnavailable");
    expect(studentPhotoErrorKey(0, "")).toBe("acd.photo.errUnavailable");
  });
  it("maps each API photo refusal to its own plain wording", () => {
    expect(studentPhotoErrorKey(413, "the photo is too large: 5 MB at most")).toBe("acd.photo.errSize");
    expect(studentPhotoErrorKey(422, "use a JPG, PNG or WebP photo")).toBe("acd.photo.errType");
    expect(studentPhotoErrorKey(422, "that photo could not be read: try another file")).toBe("acd.photo.errUnreadable");
    expect(studentPhotoErrorKey(422, "the photo is too small: at least 100x100 px")).toBe("acd.photo.errTooSmall");
    expect(studentPhotoErrorKey(422, "the photo is too big: try a smaller photo")).toBe("acd.photo.errTooBig");
    expect(studentPhotoErrorKey(422, "the photo is too large after compression: use a simpler photo")).toBe("acd.photo.errComplex");
    expect(studentPhotoErrorKey(403, "")).toBe("sch.err.forbidden");
    expect(studentPhotoErrorKey(404, "")).toBe("sch.err.notFound");
  });
  it("every photo key has real English, Roman Urdu and Urdu wording", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("acd.photo.")) as (keyof typeof en)[];
    expect(keys.length).toBeGreaterThan(15);
    for (const key of keys) {
      expect(roman[key], `roman ${key}`).toBeTruthy();
      expect(ur[key], `ur ${key}`).toBeTruthy();
      expect(roman[key], `roman ${key}`).not.toBe(en[key]);
      expect(ur[key], `ur ${key}`).not.toBe(en[key]);
    }
  });
});
