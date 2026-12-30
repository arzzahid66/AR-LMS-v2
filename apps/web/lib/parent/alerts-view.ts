import type { PhoneState } from "@/lib/parent/push";

// What the alerts card shows for each phone state, kept pure so the human
// reading of the card is unit-tested, not just eyeballed in screenshots:
// - Turn-off-only (alerts switched off / server cannot send, phone still
//   registered): the intro already says alerts are not being sent, so an
//   "Alerts are on for this phone" status underneath contradicts it. Hide
//   that one status; blocked/unsupported still explain why no button shows.
// - Compact-when-on (Live classes): once alerts are on, the teacher's job
//   on that page is joining a class, so the card shrinks to one status
//   line instead of pushing the classes down on every visit. The full
//   card (and Turn off) stays on My profile. Just turned on here keeps
//   the full card for that visit, so the confirmation is unmissable.

export type AlertsView = {
  compact: boolean;
  showStatus: boolean;
  showTurnOn: boolean;
  showTurnOff: boolean;
};

export function alertsView({
  state,
  turnOffOnly = false,
  compactWhenOn = false,
  turnedOnHere = false,
  home = false,
}: {
  state: PhoneState | null;
  turnOffOnly?: boolean;
  compactWhenOn?: boolean;
  turnedOnHere?: boolean;
  home?: boolean;
}): AlertsView {
  const compact = compactWhenOn && state === "on" && !turnedOnHere && !turnOffOnly;
  return {
    compact,
    showStatus: state !== null && !compact && !(turnOffOnly && state === "on"),
    showTurnOn: state === "off" && !turnOffOnly,
    showTurnOff: state === "on" && !home && !compact,
  };
}
