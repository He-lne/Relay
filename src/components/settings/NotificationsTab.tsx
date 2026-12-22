import { useEffect, useState } from "react";
import { type Me } from "../../../shared/types";
import { disablePush, enablePush, pushStatus, type PushStatus } from "../../lib/pwa";
import { canInstall, install, isInstalled, onInstallChange } from "../../lib/pwaInstall";
import { playMessageSound } from "../../lib/sound";
import { useDynamicT } from "../../i18n";
import { DownloadIcon } from "../ui";
import { NotifyGlobal } from "./NotifyGlobal";
import { primaryButton, errText, useSettingSaver, SectionTitle, ToggleRow, StatusLine } from "./settingsShared";

export function NotificationsTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const supported = "Notification" in window;
  const [permission, setPermission] = useState(supported ? Notification.permission : "denied");
  const [push, setPush] = useState<PushStatus | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [installable, setInstallable] = useState(canInstall());

  useEffect(() => {
    pushStatus().then(setPush, () => setPush("unsupported"));
    return onInstallChange(() => setInstallable(canInstall()));
  }, []);

  async function toggleNotifications() {
    if (me.settings.notifications) return save({ notifications: false });
    if (!supported) return;
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") save({ notifications: true });
  }

  async function togglePush() {
    setPushBusy(true);
    setPushError(null);
    try {
      setPush(push === "on" ? await disablePush() : await enablePush());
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
        {pushError && <StatusLine status={{ kind: "error", text: pushError }} />}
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

      <section className="rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <div className="flex items-center justify-between gap-3">
          <SectionTitle
            title={t("tab.notif.install")}
            hint={
              isInstalled()
                ? t("tab.notif.installed")
                : installable
                  ? t("tab.notif.installHelp")
                  : t("tab.notif.installIos")
            }
          />
          {installable && !isInstalled() && (
            <button
              onClick={() => install().then(() => setInstallable(canInstall()))}
              className={`${primaryButton} shrink-0`}
            >
              <DownloadIcon className="size-4" /> {t("tab.notif.installBtn")}
            </button>
          )}
        </div>
      </section>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Privacy & security ----------
