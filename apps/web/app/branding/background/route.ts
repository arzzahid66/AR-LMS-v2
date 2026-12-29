import { proxySchoolLogo } from "@/lib/branding/logo-proxy";
import { currentTenantSelection } from "@/lib/tenant";

// The current school's background photo (login / app backdrop), same-origin
// proxy like the logo; the API serves it only when a toggle is on.
export async function GET(request: Request) {
  return proxySchoolLogo(await currentTenantSelection(), "/api/v1/tenant/background", request);
}
