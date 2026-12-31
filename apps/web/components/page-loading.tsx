import { getServerT } from "@/lib/i18n-server";

export async function PageLoading() {
  return (
    <p role="status" className="p-6 text-sm text-muted-foreground">
      {(await getServerT())("app.loading")}
    </p>
  );
}
