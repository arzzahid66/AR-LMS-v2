import { monogramInitials } from "@/lib/branding/monogram";
import { safeColor } from "@/lib/branding/colors";
import { cn } from "@/lib/utils";

/**
 * The school's logo, or its monogram (initials on the brand gradient) when no
 * logo is uploaded. Colours default to the portal theme variables; the Super
 * Admin console passes the school's colours explicitly (its theme is neutral).
 */
export function SchoolLogo({
  name,
  logoUrl,
  size = 40,
  primaryColor,
  gradientColor,
  foregroundColor,
  className,
}: {
  /** Short name if there is one; initials come from it. */
  name: string;
  logoUrl: string | null | undefined;
  size?: number;
  primaryColor?: string;
  gradientColor?: string;
  foregroundColor?: string;
  className?: string;
}) {
  const box = { width: size, height: size };
  if (logoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- school logo from branding
      <img
        src={logoUrl}
        alt=""
        width={size}
        height={size}
        style={box}
        className={cn("shrink-0 rounded-md bg-white object-contain", className)}
      />
    );
  }
  const primary = primaryColor ? safeColor(primaryColor, "#1E40AF") : "var(--primary)";
  const gradient = gradientColor ? safeColor(gradientColor, "#3B82F6") : "var(--gradient, var(--primary))";
  return (
    <span
      aria-hidden="true"
      data-testid="school-monogram"
      style={{
        ...box,
        background: `linear-gradient(135deg, ${primary}, ${gradient})`,
        color: foregroundColor ? safeColor(foregroundColor, "#ffffff") : "var(--primary-foreground)",
        fontSize: Math.max(10, Math.round(size * 0.38)),
        printColorAdjust: "exact",
        WebkitPrintColorAdjust: "exact",
      }}
      className={cn("flex shrink-0 select-none items-center justify-center rounded-md font-bold leading-none", className)}
    >
      {monogramInitials(name)}
    </span>
  );
}
