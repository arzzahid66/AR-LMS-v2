import "server-only";
import { headers } from "next/headers";
import { deriveClientIp } from "./client-ip";

/** Visitor IP for this request (server components/actions/route handlers), or undefined. Never throws. */
export async function currentClientIp(): Promise<string | undefined> {
  try {
    return deriveClientIp(await headers());
  } catch {
    return undefined; // e.g. called outside a request scope
  }
}
