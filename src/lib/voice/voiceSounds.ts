let ctx: AudioContext | null = null;
let last = 0;

/** Soft synthesized chimes (no audio files): rising for a join, falling for a leave. Throttled so bursts stay calm. */
export function playVoiceSound(kind: "join" | "leave"): void {
  const now = Date.now();
  if (now - last < 400) return;
  last = now;
  try {
    ctx ??= new AudioContext();
    ctx.resume().catch(() => {});
    const t = ctx.currentTime;
    const notes = kind === "join" ? [523, 784] : [784, 523];
    notes.forEach((freq, i) => {
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      const at = t + i * 0.09;
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.06, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
  } catch {
    // audio not available: ignore
  }
}
