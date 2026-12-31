import { NotFoundCard } from "@/app/not-found";

// Keeps the console header and menu on a 404 inside the console (unknown school id, ...).
// inShell: centre in the shell's content area, not a second full viewport.
export default function PlatformNotFound() {
  return <NotFoundCard inShell />;
}
