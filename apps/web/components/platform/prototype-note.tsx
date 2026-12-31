import { getT, type Locale } from "@/lib/i18n";

export function PrototypeNote({ locale }: { locale?: Locale }) {
  return (
    <p role="note" className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
      {getT(locale)("platform.prototypeNote")}
    </p>
  );
}
