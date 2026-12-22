import { lazy, Suspense, useEffect, useState } from "react";
import { type Me } from "../../../shared/types";
import { disablePushHere, enablePush, pushStatus, type PushStatus } from "../../lib/pwaPush";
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
  const snap = useSettingsSnapshot();
  const badgeOn = (snap.doc.user.appBadge ?? true) !== false;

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
      setExplain(false);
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
        <ToggleRow
          title={t("tab.notif.push")}
          description={
            push === "unsupported"
              ? t("tab.notif.pushUnsupported")
              : push === "unconfigured"
                ? t("tab.notif.pushUnconfigured")
                : push === "denied"
                  ? t("tab.notif.blocked")
                  : t("tab.notif.pushHelp")
          }
          checked={push === "on"}
          disabled={pushBusy || push === null || push === "unsupported" || push === "unconfigured" || push === "denied"}
          onChange={togglePush}
        />
        {explain && push === "off" && (
          <div
            role="group"
            aria-label={t("pwa.push.explainTitle")}
            className="space-y-3 rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60"
          >
            <p className="text-sm">{t("pwa.push.explainer")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={togglePush} disabled={pushBusy} className={primaryButton}>
                {t("pwa.push.enable")}
              </button>
              <button
                type="button"
                onClick={() => setExplain(false)}
                className="min-h-11 rounded-xl px-4 text-sm font-semibold hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:hover:bg-zinc-800"
              >
                {t("pwa.push.later")}
              </button>
            </div>
          </div>
        )}
        {push === "denied" && <p className="text-sm text-zinc-600 dark:text-zinc-400">{t("pwa.push.deniedHelp")}</p>}
        {pushError && <StatusLine status={{ kind: "error", text: pushError }} />}
        <ToggleRow
          title={t("pwa.badge.label")}
          description={t("pwa.badge.help")}
          checked={badgeOn}
          onChange={() => void settingsStore().set("user", "appBadge", !badgeOn)}
        />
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
          <PushDevices refreshKey={devicesKey} />
        </Suspense>
      )}
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Privacy & security ----------
