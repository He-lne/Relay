import { lazy, Suspense, useEffect, useState } from "react";
import { loadPwaStrings } from "../i18n/pwaStrings";
import { shareIdFromUrl, stripShareFromUrl } from "../lib/share";
import { DeepLinkNotice } from "./DeepLinkNotice";
import { InstallPrompt } from "./InstallPrompt";
import { UpdateToast } from "./UpdateToast";

const SharePicker = lazy(() => import("./SharePicker").then((m) => ({ default: m.SharePicker })));

/** Lazy host for update and install UI, push upkeep and the share picker (kept out of the initial bundle). */
export default function PwaHost({ showInstall, userId }: { showInstall: boolean; userId: string | null }) {
  const [loaded, setLoaded] = useState(false);
  const [shareId, setShareId] = useState(() => shareIdFromUrl());
  useEffect(() => void loadPwaStrings().then(() => setLoaded(true)), []);

  // Signed in and unlocked: keep push healthy (never asks for permission), and give the service worker its generic text.
  useEffect(() => {
    if (!showInstall || !userId) return;
    void import("../lib/pwaPush").then((m) => m.maintainPush()).catch(() => {});
    let stop: (() => void) | undefined;
    let live = true;
    void import("../lib/offline/swBridge").then((m) => {
      if (live) stop = m.keepSwState(userId);
    });
    return () => {
      live = false;
      stop?.();
    };
  }, [showInstall, userId]);

  if (!loaded) return null; // never flash English before the language pack arrives
  return (
    <>
      {/* One stack for the bottom banners, above the composer and the home indicator, so they never overlap. */}
      <div
        data-testid="pwa-stack"
        className="pointer-events-none fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-[60] mx-auto flex max-w-md flex-col gap-2"
      >
        {showInstall && <DeepLinkNotice />}
        <UpdateToast />
        {showInstall && <InstallPrompt />}
      </div>
      {showInstall && shareId && (
        <Suspense fallback={null}>
          <SharePicker
            shareId={shareId}
            onDone={() => {
              stripShareFromUrl();
              setShareId(null);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
