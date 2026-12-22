import { scriptUrl } from "./trustedTypes";
// The noise-suppression engines (WASM + AudioWorklets). Loaded on demand from audio.ts,
// so none of this ships in the main bundle.
import {
  GtcrnWorkletNode,
  loadGtcrn,
  loadRnnoise,
  NoiseGateWorkletNode,
  RnnoiseWorkletNode,
} from "@sapphi-red/web-noise-suppressor";
import gtcrnWasmUrl from "@sapphi-red/web-noise-suppressor/gtcrn.wasm?url";
import gtcrnWorkletUrl from "@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url";
import gateWorkletUrl from "@sapphi-red/web-noise-suppressor/noiseGateWorklet.js?url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import type { AiEngine } from "./audio";

let rnnoiseWasm: Promise<ArrayBuffer> | null = null;
let gtcrnWasm: Promise<ArrayBuffer> | null = null;
const loadedModules = new WeakMap<AudioContext, Set<string>>();

async function addModule(ctx: AudioContext, url: string) {
  const set = loadedModules.get(ctx) ?? new Set<string>();
  if (!set.has(url)) {
    await ctx.audioWorklet.addModule(scriptUrl(url));
    set.add(url);
    loadedModules.set(ctx, set);
  }
}

/** The AI noise-suppression node for the chosen engine. */
export async function createAiNode(engine: AiEngine, ctx: AudioContext): Promise<AudioWorkletNode> {
  if (engine === "gtcrn") {
    gtcrnWasm ??= loadGtcrn({ url: gtcrnWasmUrl });
    const [wasmBinary] = await Promise.all([gtcrnWasm, addModule(ctx, gtcrnWorkletUrl)]);
    return new GtcrnWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
  }
  rnnoiseWasm ??= loadRnnoise({ url: rnnoiseWasmUrl, simdUrl: rnnoiseSimdWasmUrl });
  const [wasmBinary] = await Promise.all([rnnoiseWasm, addModule(ctx, rnnoiseWorkletUrl)]);
  return new RnnoiseWorkletNode(ctx, { wasmBinary, maxChannels: 1 });
}

/** Opens when you speak, closes ~0.2 s after you stop. */
export async function createGateNode(ctx: AudioContext): Promise<AudioWorkletNode> {
  await addModule(ctx, gateWorkletUrl);
  return new NoiseGateWorkletNode(ctx, {
    openThreshold: -48,
    closeThreshold: -54,
    holdMs: 200,
    maxChannels: 1,
  });
}
