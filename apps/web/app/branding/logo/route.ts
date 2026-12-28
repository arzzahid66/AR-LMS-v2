import { proxySchoolLogo } from "@/lib/branding/logo-proxy";
import { currentTenantSelection } from "@/lib/tenant";

// The current school's uploaded logo (login page, shell, print sheets).
// Same-origin so <img src> never needs the API's address; the school is the
// slug cookie / host the shell already resolved, and the API scopes by RLS.
export async function GET(request: Request) {
  return proxySchoolLogo(await currentTenantSelection(), "/api/v1/tenant/logo", request);
}
