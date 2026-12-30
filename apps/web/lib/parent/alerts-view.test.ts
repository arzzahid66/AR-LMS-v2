import { describe, expect, it } from "vitest";
import { alertsView } from "./alerts-view";

describe("alertsView", () => {
  it("off: status plus Turn on, full card", () => {
    expect(alertsView({ state: "off", compactWhenOn: true })).toEqual({
      compact: false,
      showStatus: true,
      showTurnOn: true,
      showTurnOff: false,
    });
  });

  it("on at Live classes: one compact line, no Turn off there", () => {
    expect(alertsView({ state: "on", compactWhenOn: true })).toEqual({
      compact: true,
      showStatus: false,
      showTurnOn: false,
      showTurnOff: false,
    });
  });

  it("just turned on here: full confirmation card stays for that visit", () => {
    const view = alertsView({ state: "on", compactWhenOn: true, turnedOnHere: true });
    expect(view.compact).toBe(false);
    expect(view.showStatus).toBe(true);
    expect(view.showTurnOff).toBe(true);
  });

  it("on at My profile: full card with Turn off", () => {
    const view = alertsView({ state: "on" });
    expect(view.compact).toBe(false);
    expect(view.showTurnOff).toBe(true);
  });

  it("turn-off-only and on: no 'alerts are on' under 'not being sent'", () => {
    const view = alertsView({ state: "on", turnOffOnly: true, compactWhenOn: true });
    expect(view.compact).toBe(false);
    expect(view.showStatus).toBe(false);
    expect(view.showTurnOn).toBe(false);
    expect(view.showTurnOff).toBe(true);
  });

  it("turn-off-only but blocked: status still explains the missing button", () => {
    const view = alertsView({ state: "blocked", turnOffOnly: true });
    expect(view.showStatus).toBe(true);
    expect(view.showTurnOn).toBe(false);
    expect(view.showTurnOff).toBe(false);
  });

  it("checking: nothing actionable yet", () => {
    expect(alertsView({ state: null, compactWhenOn: true })).toEqual({
      compact: false,
      showStatus: false,
      showTurnOn: false,
      showTurnOff: false,
    });
  });
});
