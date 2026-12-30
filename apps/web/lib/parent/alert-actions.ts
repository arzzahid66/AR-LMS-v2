"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionOwner } from "@/lib/auth/api";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { LEAVING_COOKIE, type PhoneKeys } from "@/lib/parent/push";
import { scall, signal } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Phone alert settings (API mode): parent and staff surfaces share the login guard;
// the API checks the role, the flags and the push address on each endpoint.

export type AlertResult = "ok" | "unsupported" | "not_set_up" | "other_login" | "failed";

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const text = (v: unknown) => (typeof v === "string" && v.length <= 2000 ? v : "");

/** `owner`: the login the page or worker was made for. A tab left open from another login is refused. */
async function isOwner(owner: string): Promise<boolean> {
  const me = await scall((c) => c.GET("/api/v1/auth/me", { cache: "no-store", signal: signal() }));
  return me.kind === "ok" && owner === (await sessionOwner(me.data.id));
}

async function saveTo(path: "/api/v1/parent/alerts/phone" | "/api/v1/staff/alerts/phone", phone: PhoneKeys, owner: string): Promise<AlertResult> {
  await guard();
  if ((await cookies()).get(LEAVING_COOKIE)) return "failed"; // a sign-out has started on this phone
  if (!(await isOwner(owner))) return "other_login";
  const body = { endpoint: text(phone?.endpoint), p256dh: text(phone?.p256dh), auth: text(phone?.auth) };
  const r = await scall((c) => c.PUT(path, { body, signal: writeSignal() }));
  if (r.kind === "ok") return "ok";
  if (r.kind !== "invalid") return "failed";
  return r.detail.includes("not set up") ? "not_set_up" : "unsupported";
}

export async function savePhone(phone: PhoneKeys, owner: string): Promise<AlertResult> {
  return saveTo("/api/v1/parent/alerts/phone", phone, owner);
}

/** Teacher/staff own-device alerts (live-class reminders): same guard, staff endpoint. */
export async function saveStaffPhone(phone: PhoneKeys, owner: string): Promise<AlertResult> {
  return saveTo("/api/v1/staff/alerts/phone", phone, owner);
}

async function removeFrom(path: "/api/v1/parent/alerts/phone/off" | "/api/v1/staff/alerts/phone/off", endpoint: string): Promise<void> {
  await guard();
  await scall((c) => c.POST(path, { body: { endpoint: text(endpoint) }, signal: writeSignal() }));
}

export async function removePhone(endpoint: string): Promise<void> {
  return removeFrom("/api/v1/parent/alerts/phone/off", endpoint);
}

export async function removeStaffPhone(endpoint: string): Promise<void> {
  return removeFrom("/api/v1/staff/alerts/phone/off", endpoint);
}

export async function setMutePresent(mute: boolean, owner: string): Promise<boolean> {
  await guard();
  if (!(await isOwner(owner))) return false;
  const r = await scall((c) => c.PUT("/api/v1/parent/alerts/mute", { body: { mute_present: mute === true }, signal: writeSignal() }));
  return r.kind === "ok";
}
