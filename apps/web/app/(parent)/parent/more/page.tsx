import { notFound } from "next/navigation";
import { ApiParentMorePage } from "@/components/parent/api-pages";
import { isApiMode } from "@/lib/tenant";

// API mode only.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode()) notFound();
  const child = (await searchParams).child;
  return <ApiParentMorePage child={typeof child === "string" ? child : undefined} />;
}
