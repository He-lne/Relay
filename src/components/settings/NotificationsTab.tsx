import { useEffect, useState } from "react";
import { type Me } from "../../../shared/types";
import {
  canInstall,
  disablePush,
  enablePush,
  install,
  isInstalled,
  onInstallChange,
  pushStatus,
  type PushStatus,
} from "../../lib/pwa";
import { playMessageSound } from "../../lib/sound";
import { DownloadIcon } from "../ui";
import { primaryButton, errText, useSettingSaver, SectionTitle, ToggleRow, StatusLine } from "./settingsShared";

export function NotificationsTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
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
        <SectionTitle title="Alerts" />
        <ToggleRow
          title="Notifications while Relay is open"
          description={
            !supported
              ? "Not supported in this browser."
              : permission === "denied"
                ? "Blocked by your browser. Allow notifications for this site in your browser settings."
                : "Get notified about new messages when Relay is in the background."
          }
          checked={me.settings.notifications && permission === "granted"}
          disabled={!supported || permission === "denied"}
          onChange={toggleNotifications}
        />
        <ToggleRow
          title="Push notifications"
          description={
            push === "unsupported"
              ? "Not supported in this browser. On iPhone, add Relay to your Home Screen first."
              : push === "unconfigured"
                ? "Not set up on this server yet."
                : push === "denied"
                  ? "Blocked by your browser. Allow notifications for this site in your browser settings."
                  : "Get notified even when Relay is closed. Pushes never contain your messages, just that something arrived."
          }
          checked={push === "on"}
          disabled={pushBusy || push === null || push === "unsupported" || push === "unconfigured" || push === "denied"}
          onChange={togglePush}
        />
        {pushError && <StatusLine status={{ kind: "error", text: pushError }} />}
        <ToggleRow
          title="Show message text"
          description="Notifications show what was said. Turn off to only show who it's from."
          checked={me.settings.notificationPreview}
          onChange={() => save({ notificationPreview: !me.settings.notificationPreview })}
        />
        <ToggleRow
          title="Message sounds"
          description="Play a soft sound for new messages in other chats."
          checked={me.settings.sounds}
          onChange={() => {
            if (!me.settings.sounds) playMessageSound();
            save({ sounds: !me.settings.sounds });
          }}
        />
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Mute individual chats from their menu (right-click or long-press in the chat list).
        </p>
      </section>

      <section className="rounded-2xl bg-zinc-50 p-4 dark:bg-zinc-800/60">
        <div className="flex items-center justify-between gap-3">
          <SectionTitle
            title="Install the app"
            hint={
              isInstalled()
                ? "Relay is installed on this device. ✓"
                : installable
                  ? "Add Relay to your home screen or desktop. It opens in its own window, like a native app."
                  : "On iPhone/iPad: tap Share, then Add to Home Screen. On other browsers, use the menu's Install option."
            }
          />
          {installable && !isInstalled() && (
            <button
              onClick={() => install().then(() => setInstallable(canInstall()))}
              className={`${primaryButton} shrink-0`}
            >
              <DownloadIcon className="size-4" /> Install
            </button>
          )}
        </div>
      </section>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Privacy & security ----------
