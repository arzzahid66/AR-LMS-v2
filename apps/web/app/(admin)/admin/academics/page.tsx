import { notFound } from "next/navigation";
import { ApiAcademicsPage } from "@/components/students/academics-page";
import { one } from "@/lib/parent/views";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode()) notFound(); // prototype mock mode has no setup screens
  const q = await searchParams;
  return <ApiAcademicsPage tab={one(q.tab)} classId={one(q.class)} />;
}
