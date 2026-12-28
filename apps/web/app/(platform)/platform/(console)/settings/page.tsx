import { redirect } from "next/navigation";

// Settings home is Domain settings for now (the only console setting).
export default function PlatformSettingsPage() {
  redirect("/platform/settings/domains");
}
