import { useEffect, useState } from "react";
import { loadPwaStrings } from "../i18n/pwaStrings";
import { InstallPrompt } from "./InstallPrompt";
import { UpdateToast } from "./UpdateToast";

/** Lazy host for update and install UI (kept out of the initial bundle). */
export default function PwaHost({ showInstall }: { showInstall: boolean }) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => void loadPwaStrings().then(() => setLoaded(true)), []);
  if (!loaded) return null; // never flash English before the language pack arrives
  return (
    <>
      <UpdateToast />
      {showInstall && <InstallPrompt />}
    </>
  );
}
