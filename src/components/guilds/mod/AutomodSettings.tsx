import { useRef, useState, type ReactNode } from "react";
import {
  AUTOMOD_ACTIONS,
  AUTOMOD_LIMITS,
  AutomodError,
  CLIENT_ACTIONS,
  DEFAULT_AUTOMOD,
  LINK_MODES,
  parseAutomod,
  type AutomodConfig,
  type ServerRule,
} from "../../../../shared/automod";
import { useDynamicT } from "../../../i18n/core";
import { guildApi } from "../../../lib/guilds/guildApi";
import { refreshStructure, useGuilds } from "../../../lib/guilds/guildStore";
import { Alert, btnPrimary, field, useRun } from "./shared";

const lines = (v: string): string[] =>
  v
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

function Toggle({
  checked,
  onChange,
  label,
  help,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  help?: string;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent,#4f46e5)]"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        <span className="block font-medium">{label}</span>
        {help && <span className="block text-xs text-zinc-600 dark:text-zinc-300">{help}</span>}
      </span>
    </label>
  );
}

function Num({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const [raw, setRaw] = useState<string | null>(null);
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={raw ?? value}
        onChange={(e) => {
          setRaw(e.target.value);
          const n = Math.round(Number(e.target.value));
          // An emptied field stays empty while typing; the last good number is kept and shown again on blur.
          if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
        onBlur={() => setRaw(null)}
        className={field}
      />
    </div>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="mt-5 rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      {note && <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{note}</p>}
      {children}
    </fieldset>
  );
}

function ServerRuleEditor({
  id,
  title,
  limitLabel,
  rule,
  min,
  max,
  onChange,
}: {
  id: string;
  title: string;
  limitLabel: string;
  rule: ServerRule;
  min: number;
  max: number;
  onChange: (r: ServerRule) => void;
}) {
  const t = useDynamicT();
  return (
    <div className="mt-2">
      <Toggle checked={rule.on} onChange={(on) => onChange({ ...rule, on })} label={title} />
      {rule.on && (
        <div className="ms-8 grid gap-3 sm:grid-cols-3">
          <Num
            id={`${id}-max`}
            label={limitLabel}
            value={rule.max}
            min={min}
            max={max}
            onChange={(n) => onChange({ ...rule, max: n })}
          />
          <div>
            <label htmlFor={`${id}-act`} className="mb-1.5 block text-sm font-medium">
              {t("guild.mod.automod.action")}
            </label>
            <select
              id={`${id}-act`}
              className={field}
              value={rule.action}
              onChange={(e) => onChange({ ...rule, action: e.target.value as ServerRule["action"] })}
            >
              {AUTOMOD_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {t(`guild.mod.automod.action.${a}`)}
                </option>
              ))}
            </select>
          </div>
          {rule.action === "timeout" && (
            <Num
              id={`${id}-min`}
              label={t("guild.mod.automod.minutes")}
              value={rule.minutes}
              min={AUTOMOD_LIMITS.timeoutMinMinutes}
              max={AUTOMOD_LIMITS.timeoutMaxMinutes}
              onChange={(n) => onChange({ ...rule, minutes: n })}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** Automod rules editor (needs Manage server). Two labelled layers: server-enforced counters and advisory client filters. */
export default function AutomodSettings() {
  const t = useDynamicT();
  const guildId = useGuilds((s) => s.activeGuild);
  const structure = useGuilds((s) => s.structure);
  const start = structure?.automod ?? DEFAULT_AUTOMOD;
  const [cfg, setCfg] = useState<AutomodConfig>(start);
  const [words, setWords] = useState(start.words.join("\n"));
  const [hosts, setHosts] = useState(start.links.hosts.join("\n"));
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { busy, error, run } = useRun();
  const saveBtn = useRef<HTMLButtonElement>(null);
  const patch = (p: Partial<AutomodConfig>) => {
    setSaved(false);
    setCfg((c) => ({ ...c, ...p }));
  };
  const used = lines(words).length + lines(hosts).length;

  const toggleIn = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = async () => {
    if (!guildId) return;
    const next: AutomodConfig = { ...cfg, words: lines(words), links: { ...cfg.links, hosts: lines(hosts) } };
    setProblem(null);
    if (next.words.length + next.links.hosts.length > AUTOMOD_LIMITS.entries)
      return setProblem(t("guild.mod.automod.tooMany", { max: AUTOMOD_LIMITS.entries }));
    let clean: AutomodConfig;
    try {
      clean = parseAutomod(next);
    } catch (e) {
      return setProblem(e instanceof AutomodError ? e.message : t("guild.mod.error"));
    }
    if (
      await run(async () => {
        await guildApi.setAutomod(guildId, clean);
        await refreshStructure();
      })
    ) {
      setCfg(clean);
      setWords(clean.words.join("\n"));
      setHosts(clean.links.hosts.join("\n"));
      setSaved(true);
    }
    // A disabled button drops focus; give it back so Escape and Tab keep working inside the dialog.
    window.setTimeout(() => saveBtn.current?.focus(), 0);
  };

  const roles = (structure?.roles ?? []).filter((r) => r.position > 0);
  const channels = (structure?.channels ?? []).filter((c) => c.type !== "voice");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{t("guild.mod.automod.intro")}</p>

      <Group title={t("guild.mod.automod.serverTitle")} note={t("guild.mod.automod.serverNote")}>
        <ServerRuleEditor
          id="am-rate"
          title={t("guild.mod.automod.rate")}
          limitLabel={t("guild.mod.automod.rateMax")}
          rule={cfg.rate}
          min={AUTOMOD_LIMITS.rateMin}
          max={AUTOMOD_LIMITS.rateMax}
          onChange={(rate) => patch({ rate })}
        />
        <ServerRuleEditor
          id="am-men"
          title={t("guild.mod.automod.mentions")}
          limitLabel={t("guild.mod.automod.mentionMax")}
          rule={cfg.mentions}
          min={AUTOMOD_LIMITS.mentionMin}
          max={AUTOMOD_LIMITS.mentionMax}
          onChange={(mentions) => patch({ mentions })}
        />
        <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t("guild.mod.automod.moderatorsExempt")}</p>
      </Group>

      <Group title={t("guild.mod.automod.clientTitle")} note={t("guild.mod.automod.clientNote")}>
        <label htmlFor="am-words" className="mb-1.5 block text-sm font-medium">
          {t("guild.mod.automod.words")}
        </label>
        <textarea
          id="am-words"
          dir="auto"
          className={`${field} min-h-24 font-mono`}
          value={words}
          aria-describedby="am-words-help"
          onChange={(e) => {
            setSaved(false);
            setWords(e.target.value);
          }}
        />
        <p id="am-words-help" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
          {t("guild.mod.automod.wordsHelp")}
        </p>

        <div className="mt-4">
          <label htmlFor="am-links" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.automod.links")}
          </label>
          <select
            id="am-links"
            className={field}
            value={cfg.links.mode}
            onChange={(e) => patch({ links: { ...cfg.links, mode: e.target.value as AutomodConfig["links"]["mode"] } })}
          >
            {LINK_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`guild.mod.automod.links.${m}`)}
              </option>
            ))}
          </select>
          {cfg.links.mode !== "off" && (
            <div className="mt-3">
              <label htmlFor="am-hosts" className="mb-1.5 block text-sm font-medium">
                {t("guild.mod.automod.hosts")}
              </label>
              <textarea
                id="am-hosts"
                dir="ltr"
                className={`${field} min-h-20 font-mono`}
                value={hosts}
                aria-describedby="am-hosts-help"
                onChange={(e) => {
                  setSaved(false);
                  setHosts(e.target.value);
                }}
              />
              <p id="am-hosts-help" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
                {t("guild.mod.automod.hostsHelp")}
              </p>
            </div>
          )}
        </div>
        <p className="mt-2 text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
          {t("guild.mod.automod.used", { n: used, max: AUTOMOD_LIMITS.entries })}
        </p>

        <div className="mt-4">
          <Toggle
            checked={cfg.caps.on}
            onChange={(on) => patch({ caps: { ...cfg.caps, on } })}
            label={t("guild.mod.automod.caps")}
          />
          {cfg.caps.on && (
            <div className="ms-8 max-w-xs">
              <Num
                id="am-caps"
                label={t("guild.mod.automod.capsPercent")}
                value={cfg.caps.percent}
                min={AUTOMOD_LIMITS.capsMin}
                max={AUTOMOD_LIMITS.capsMax}
                onChange={(percent) => patch({ caps: { ...cfg.caps, percent } })}
              />
            </div>
          )}
          <Toggle
            checked={cfg.repeat.on}
            onChange={(on) => patch({ repeat: { ...cfg.repeat, on } })}
            label={t("guild.mod.automod.repeat")}
            help={t("guild.mod.automod.repeatHelp")}
          />
          {cfg.repeat.on && (
            <div className="ms-8 max-w-xs">
              <Num
                id="am-rep"
                label={t("guild.mod.automod.repeatCount")}
                value={cfg.repeat.count}
                min={AUTOMOD_LIMITS.repeatMin}
                max={AUTOMOD_LIMITS.repeatMax}
                onChange={(count) => patch({ repeat: { ...cfg.repeat, count } })}
              />
            </div>
          )}
        </div>

        <div className="mt-4">
          <label htmlFor="am-client" className="mb-1.5 block text-sm font-medium">
            {t("guild.mod.automod.client")}
          </label>
          <select
            id="am-client"
            className={field}
            value={cfg.client}
            onChange={(e) => patch({ client: e.target.value as AutomodConfig["client"] })}
          >
            {CLIENT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {t(`guild.mod.automod.client.${a}`)}
              </option>
            ))}
          </select>
        </div>
        <Toggle
          checked={cfg.autoReport}
          onChange={(autoReport) => patch({ autoReport })}
          label={t("guild.mod.automod.autoReport")}
          help={t("guild.mod.automod.autoReportHelp")}
        />
      </Group>

      <Group title={t("guild.mod.automod.exemptRoles")}>
        {roles.map((r) => (
          <Toggle
            key={r.id}
            checked={cfg.exemptRoles.includes(r.id)}
            onChange={() => patch({ exemptRoles: toggleIn(cfg.exemptRoles, r.id) })}
            label={r.name}
          />
        ))}
      </Group>
      <Group title={t("guild.mod.automod.exemptChannels")}>
        {channels.map((c) => (
          <Toggle
            key={c.id}
            checked={cfg.exemptChannels.includes(c.id)}
            onChange={() => patch({ exemptChannels: toggleIn(cfg.exemptChannels, c.id) })}
            label={`# ${c.name}`}
          />
        ))}
      </Group>

      <Alert message={problem ?? error} />
      <div className="mt-4 flex items-center gap-3">
        <button ref={saveBtn} type="submit" className={btnPrimary} disabled={busy}>
          {t("guild.mod.automod.save")}
        </button>
        <span role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
          {saved ? t("guild.mod.automod.saved") : ""}
        </span>
      </div>
    </form>
  );
}
