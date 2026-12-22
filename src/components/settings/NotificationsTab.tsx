import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { type Me } from "../../../shared/types";
import { disablePushHere, enablePush, pushStatus, type PushStatus } from "../../lib/pwaPush";
import { iosHint, isInstalled } from "../../lib/pwaInstall";
import { loadPwaStrings } from "../../i18n/pwaStrings";
import { useSettingsSnapshot } from "../../lib/notify/useNotifyPrefs";
import { settingsStore } from "../../lib/settingsStore";
import { playMessageSound } from "../../lib/sound";
import { useDynamicT } from "../../i18n";
import { NotifyGlobal } from "./NotifyGlobal";
import { primaryButton, errText, useSettingSaver, SectionTitle, ToggleRow, StatusLine } from "./settingsShared";

const PushDevices = lazy(() => import("./PushDevices").then((m) => ({ default: m.PushDevices })));

export function NotificationsTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const supported = "Notification" in window;
  const [permission, setPermission] = useState(supported ? Notification.permission : "denied");
  const [push, setPush] = useState<PushStatus | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [explain, setExplain] = useState(false);
  const [devicesKey, setDevicesKey] = useState(0);
  const explainer = useRef<HTMLDivElement>(null);
  const pushRow = useRef<HTMLDivElement>(null);
  const snap = useSettingsSnapshot();
  const badgeOn = (snap.doc.user.appBadge ?? true) !== false;
  const canBadge = "setAppBadge" in navigator; // hide the switch where the Badging API does not exist
  // iPhone and iPad only offer push to an app added to the Home Screen: say so instead of a dead switch.
  const iosNeedsInstall = push === "unsupported" && iosHint() && !isInstalled();

  // The explainer opens with focus on it (its label and text are read out); closing hands focus back to the switch.
  useEffect(() => {
    if (explain) explainer.current?.focus();
  }, [explain]);
  const closeExplainer = () => {
    setExplain(false);
    requestAnimationFrame(() => pushRow.current?.querySelector<HTMLElement>('[role="switch"]')?.focus());
  };

  useEffect(() => {
    void loadPwaStrings();
    pushStatus().then(setPush, () => setPush("unsupported"));
  }, []);

  async function toggleNotifications() {
    if (me.settings.notifications) return save({ notifications: false });
    if (!supported) return;
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") save({ notifications: true });
  }

  /** Turning push on first explains what it does; the browser's permission prompt comes only from the button there. */
  async function togglePush() {
    if (push !== "on" && !explain) return setExplain(true);
    setPushBusy(true);
    setPushError(null);
    try {
      setPush(push === "on" ? await disablePushHere() : await enablePush());
      if (explain) closeExplainer();
      setDevicesKey((k) => k + 1);
    } catch (err) {
      setPushError(errText(err));
    } finally {
      setPushBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <section className="space-y-4">
        <SectionTitle title={t("tab.notif.alerts")} />
        <ToggleRow
          title={t("tab.notif.open")}
          description={
            !supported
              ? t("tab.notif.unsupported")
              : permission === "denied"
                ? t("tab.notif.blocked")
                : t("tab.notif.openHelp")
          }
          checked={me.settings.notifications && permission === "granted"}
          disabled={!supported || permission === "denied"}
          onChange={toggleNotifications}
        />
        <div ref={pushRow}>
          <ToggleRow
            title={t("tab.notif.push")}
            description={
              push === null
                ? t("pwa.push.checking")
                : iosNeedsInstall
                  ? t("pwa.push.iosInstall")
                  : push === "unsupported"
                    ? t("tab.notif.pushUnsupported")
                    : push === "unconfigured"
                      ? t("tab.notif.pushUnconfigured")
                      : push === "denied"
                        ? t("tab.notif.blocked")
                        : t("tab.notif.pushHelp")
            }
            checked={push === "on"}
            disabled={
              pushBusy || push === null || push === "unsupported" || push === "unconfigured" || push === "denied"
            }
            onChange={togglePush}
          />
        </div>
        {explain && push === "off" && (
          <div
            ref={explainer}
            tabIndex={-1}
            role="group"
            aria-label={t("pwa.push.explainTitle")}
            aria-describedby="push-explainer-text"
            onKeyDown={(e) => e.key === "Escape" && closeExplainer()}
            className="space-y-3 rounded-2xl bg-zinc-50 p-4 outline-none focus-visible:outline-2 focus-visible:outline-sky-500 dark:bg-zinc-800/60"
          >
            <p id="push-explainer-text" className="text-sm">
              {t("pwa.push.explainer")}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={togglePush} disabled={pushBusy} className={primaryButton}>
                {t("pwa.push.enable")}
              </button>
              <button
                type="button"
                onClick={closeExplainer}
                className="min-h-11 min-w-11 rounded-xl px-4 text-sm font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800"
              >
                {t("pwa.push.later")}
              </button>
            </div>
          </div>
        )}
        {/* Always mounted, so the text is announced when it appears. */}
        <p role="status" className="text-sm text-zinc-600 empty:mb-0! dark:text-zinc-400">
          {push === "denied" ? t("pwa.push.deniedHelp") : null}
        </p>
        {pushError && <StatusLine status={{ kind: "error", text: pushError }} />}
        {canBadge && (
          <ToggleRow
            title={t("pwa.badge.label")}
            description={t("pwa.badge.help")}
            checked={badgeOn}
            onChange={() => void settingsStore().set("user", "appBadge", !badgeOn)}
          />
        )}
        <ToggleRow
          title={t("settings.notificationPreview.label")}
          description={t("tab.notif.previewHelp")}
          checked={me.settings.notificationPreview}
          onChange={() => save({ notificationPreview: !me.settings.notificationPreview })}
        />
        <ToggleRow
          title={t("tab.notif.sounds")}
          description={t("tab.notif.soundsHelp")}
          checked={me.settings.sounds}
          onChange={() => {
            if (!me.settings.sounds) playMessageSound();
            save({ sounds: !me.settings.sounds });
          }}
        />
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("tab.notif.muteHint")}</p>
      </section>

      <NotifyGlobal />

      {push === "on" && (
        <Suspense fallback={null}>
          <PushDevices
            refreshKey={devicesKey}
            onRemoved={() => pushStatus().then(setPush, () => setPush("unsupported"))}
          />
        </Suspense>
      )}
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Privacy & security ----------
