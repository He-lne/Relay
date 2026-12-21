import { useEffect, useRef, useState } from "react";
import { type Me, type NoiseSuppression } from "../../../shared/types";
import { createAudioContext, micConstraints, processMic, type VoiceSettings } from "../../lib/audio";
import { deviceProblem, type DeviceProblem } from "../../lib/media";
import { DeviceHelp } from "../DeviceHelp";
import { useSettingSaver, SectionTitle, ToggleRow, StatusLine } from "./settingsShared";

const SUPPRESSION: [NoiseSuppression, string, string][] = [
  [
    "ai",
    "AI noise suppression",
    "A neural network removes fans, keyboards, traffic and background voices while keeping yours clear, like Discord's Krisp.",
  ],
  ["standard", "Standard", "Your browser's built-in noise filter. Lighter, but lets more background noise through."],
  ["off", "Off", "Your raw microphone. Best for music or a professional mic."],
];

export function VoiceTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  return (
    <div className="space-y-7">
      <section>
        <SectionTitle
          title="Noise suppression"
          hint="Used in calls and voice messages. Everything runs on your device."
        />
        <div className="mt-3 space-y-2" role="radiogroup" aria-label="Noise suppression">
          {SUPPRESSION.map(([value, title, description]) => (
            <button
              key={value}
              role="radio"
              aria-checked={s.noiseSuppression === value}
              onClick={() => save({ noiseSuppression: value })}
              className={`flex w-full items-start gap-3 rounded-xl p-3 text-start ring-1 transition ${
                s.noiseSuppression === value
                  ? "bg-accent/10 ring-2 ring-accent"
                  : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              <span
                className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full ring-2 ${
                  s.noiseSuppression === value ? "ring-accent" : "ring-zinc-300 dark:ring-zinc-600"
                }`}
              >
                {s.noiseSuppression === value && <span className="size-2 rounded-full bg-accent" />}
              </span>
              <span>
                <span className="flex items-center gap-2 text-sm font-medium">
                  {title}
                  {value === "ai" && (
                    <span className="rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-accent-ink uppercase">
                      Best
                    </span>
                  )}
                </span>
                <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">{description}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <SectionTitle title="Voice processing" />
        <ToggleRow
          title="Echo cancellation"
          description="Stops the other person hearing themselves through your speakers."
          checked={s.echoCancellation}
          onChange={() => save({ echoCancellation: !s.echoCancellation })}
        />
        <ToggleRow
          title="Automatic gain control"
          description="Keeps your volume steady whether you whisper or shout."
          checked={s.autoGainControl}
          onChange={() => save({ autoGainControl: !s.autoGainControl })}
        />
        <ToggleRow
          title="Noise gate"
          description="Fully silences your mic between words, so quiet background sounds never get through."
          checked={s.noiseGate}
          onChange={() => save({ noiseGate: !s.noiseGate })}
        />
        <ToggleRow
          title="Clean up the other person's voice"
          description="Also runs AI noise suppression on what you hear, on your device. Useful when a friend calls from somewhere noisy."
          checked={s.cleanIncoming}
          onChange={() => save({ cleanIncoming: !s.cleanIncoming })}
        />
      </section>

      <MicTest voice={s} />
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

/** Like Discord's "Let's check": a live level meter with your settings applied, and optional listen-back. */
function MicTest({ voice }: { voice: VoiceSettings }) {
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [mode, setMode] = useState<string | null>(null);
  const [engine, setEngine] = useState<string | undefined>(undefined);
  const [listen, setListen] = useState(false);
  const [problem, setProblem] = useState<DeviceProblem | null>(null);
  const session = useRef<{ stop: () => void; setListen: (on: boolean) => void } | null>(null);

  // Restart with new settings when they change mid-test.
  const key = JSON.stringify(voice);
  useEffect(() => {
    if (!running) return;
    session.current?.stop();
    session.current = null;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => session.current?.stop(), []);

  async function start() {
    const ctx = createAudioContext();
    let raw: MediaStream;
    try {
      raw = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(voice) });
    } catch (err) {
      ctx.close().catch(() => {});
      setProblem(deviceProblem(err));
      setRunning(false);
      return;
    }
    const processed = await processMic(raw, voice, ctx);
    const source = ctx.createMediaStreamSource(processed.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const monitor = ctx.createGain();
    monitor.gain.value = 0;
    source.connect(monitor).connect(ctx.destination);
    const buf = new Float32Array(analyser.fftSize);
    let raf = 0;
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-8);
      setLevel(Math.min(1, Math.max(0, (db + 60) / 55)));
      raf = requestAnimationFrame(tick);
    };
    tick();
    setMode(processed.mode);
    setEngine(processed.engine);
    session.current = {
      stop: () => {
        cancelAnimationFrame(raf);
        processed.dispose();
        raw.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
        setLevel(0);
      },
      setListen: (on) => monitor.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, 0.05),
    };
    session.current.setListen(listen);
  }

  function toggle() {
    if (running) {
      session.current?.stop();
      session.current = null;
      setRunning(false);
      setListen(false);
    } else {
      setRunning(true);
      void start();
    }
  }

  return (
    <section className="rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle
          title="Mic test"
          hint={
            running ? "Say something — this is how you sound to others." : "Check your microphone with these settings."
          }
        />
        <button
          onClick={toggle}
          className={`shrink-0 rounded-xl px-4 py-2 text-sm font-semibold transition ${
            running ? "bg-red-600 text-white hover:bg-red-500" : "bg-accent text-accent-ink hover:opacity-90"
          }`}
        >
          {running ? "Stop" : "Let's check"}
        </button>
      </div>
      <div
        className="mt-4 flex h-3 gap-[3px]"
        aria-label="Microphone level"
        role="meter"
        aria-valuenow={Math.round(level * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: 32 }, (_, i) => (
          <span
            key={i}
            className={`flex-1 rounded-full transition-colors duration-75 ${
              i / 32 < level
                ? i > 26
                  ? "bg-red-500"
                  : i > 20
                    ? "bg-amber-400"
                    : "bg-emerald-500"
                : "bg-zinc-200 dark:bg-zinc-700"
            }`}
          />
        ))}
      </div>
      {running && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            Active:{" "}
            <span className="font-medium text-zinc-700 dark:text-zinc-200">
              {mode === "ai"
                ? `AI noise suppression (${engine === "gtcrn" ? "GTCRN, max quality" : "RNNoise, battery saver"})`
                : mode === "standard"
                  ? "Standard"
                  : "Off"}
              {mode && mode !== voice.noiseSuppression && " (AI isn't supported in this browser)"}
            </span>
          </span>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={listen}
              onChange={(e) => {
                setListen(e.target.checked);
                session.current?.setListen(e.target.checked);
              }}
              className="accent-[var(--accent)]"
            />
            Hear yourself (use headphones)
          </label>
        </div>
      )}
      {problem && <DeviceHelp problem={problem} device="microphone" onClose={() => setProblem(null)} />}
    </section>
  );
}

// ---------- Notifications ----------
