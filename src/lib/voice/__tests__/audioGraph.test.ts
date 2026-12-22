import { describe, expect, it } from "vitest";
import {
  bitrateBps,
  clamp,
  gateStep,
  MAX_BITRATE_KBPS,
  meterPercent,
  percentToGain,
  rmsLevel,
  speakingStep,
  thresholdToLevel,
} from "../audioGraph";
import { REGISTRY } from "../../../../shared/settings";

describe("audioGraph helpers", () => {
  it("clamps percent to a 0 to 2.0 gain", () => {
    expect(percentToGain(100)).toBe(1);
    expect(percentToGain(0)).toBe(0);
    expect(percentToGain(200)).toBe(2);
    expect(percentToGain(500)).toBe(2);
    expect(percentToGain(-20)).toBe(0);
    expect(percentToGain(NaN)).toBe(0);
    expect(clamp(5, 0, 3)).toBe(3);
  });

  it("never asks for more than 64 kbps", () => {
    expect(bitrateBps(128)).toBe(MAX_BITRATE_KBPS * 1000);
    expect(bitrateBps("64")).toBe(64_000);
    expect(bitrateBps(32)).toBe(32_000);
    expect(bitrateBps("junk")).toBe(32_000);
    expect(bitrateBps(1)).toBe(8_000);
  });

  it("registry only offers bitrates up to 64 and device ids stay on the device", () => {
    const def = REGISTRY.find((d) => d.key === "voiceBitrate");
    expect(def?.type === "enum" && Math.max(...def.options.map(Number))).toBeLessThanOrEqual(64);
    for (const k of ["voiceInputDevice", "voiceOutputDevice"]) {
      const d = REGISTRY.find((x) => x.key === k)!;
      expect(d.scopes).toEqual(["device"]);
      expect(d.sync).toBe(false);
    }
  });

  it("computes RMS from time-domain bytes", () => {
    expect(rmsLevel(new Uint8Array(64).fill(128))).toBe(0);
    expect(rmsLevel(new Uint8Array([255, 0, 255, 0]))).toBeCloseTo(0.996, 2);
    expect(rmsLevel([])).toBe(0);
  });

  it("maps the gate threshold percent to a rising level", () => {
    expect(thresholdToLevel(0)).toBeLessThan(thresholdToLevel(50));
    expect(thresholdToLevel(50)).toBeLessThan(thresholdToLevel(100));
    expect(thresholdToLevel(100)).toBeCloseTo(0.1, 2);
  });

  it("shapes the meter between 0 and 100", () => {
    expect(meterPercent(0)).toBe(0);
    expect(meterPercent(1)).toBe(100);
    expect(meterPercent(0.1)).toBeGreaterThan(meterPercent(0.01));
  });

  it("gate opens at once and closes after the hold time", () => {
    let g = { open: false, lastAbove: 0 };
    g = gateStep(g, 0.2, 0.1, 1000);
    expect(g.open).toBe(true);
    g = gateStep(g, 0.01, 0.1, 1100, 250);
    expect(g.open).toBe(true);
    g = gateStep(g, 0.01, 0.1, 1300, 250);
    expect(g.open).toBe(false);
    g = gateStep(g, 0.01, 0.1, 5000, 250);
    expect(g.open).toBe(false);
  });

  it("speaking indicator holds briefly so it does not flicker", () => {
    let s = { open: false, lastAbove: 0 };
    s = speakingStep(s, 0.1, 100);
    expect(s.open).toBe(true);
    s = speakingStep(s, 0, 250);
    expect(s.open).toBe(true);
    s = speakingStep(s, 0, 500);
    expect(s.open).toBe(false);
  });
});
