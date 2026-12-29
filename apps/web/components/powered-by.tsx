import { getT } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { PLATFORM_NAME } from "@/lib/platform";

export async function PoweredBy() {
  return (
    <p className="px-4 py-3 text-center text-xs text-muted-foreground print:hidden">
      {getT(await getServerLocale())("app.poweredBy", { name: PLATFORM_NAME })}
    </p>
  );
}
