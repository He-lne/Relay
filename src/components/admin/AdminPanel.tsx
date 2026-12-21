import { useEffect, useState, type ReactNode } from "react";
import { type Me } from "../../../shared/types";
import { api } from "../../lib/api";
import { AdminReports } from "./AdminReports";
import { OwnerConversations } from "./OwnerConversations";
import { BackIcon, CheckIcon, ShieldIcon } from "../ui";
import { Overview } from "./Overview";
import { Users } from "./Users";
import { Badge } from "./adminShared";
import { AuditLog } from "./AuditLog";
import { SiteControls } from "./SiteControls";

type Tab = "overview" | "users" | "reports" | "conversations" | "site" | "audit";

export function AdminPanel({ me, onClose, callPill }: { me: Me; onClose: () => void; callPill?: ReactNode }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [toast, setToast] = useState<string | null>(null);
  const [openReports, setOpenReports] = useState(0);
  useEffect(() => {
    api.admin.reports("open").then(
      (r) => setOpenReports(r.open),
      () => {},
    );
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Esc goes back to the chats (unless a dialog is open — it handles Esc itself).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const tabs: [Tab, string][] = [
    ["overview", "Overview"],
    ["users", "Users"],
    ["reports", "Reports"],
    ...(me.superAdmin
      ? ([
          ["conversations", "Conversations"],
          ["site", "Site"],
        ] as [Tab, string][])
      : []),
    ["audit", "Audit log"],
  ];

  return (
    <div className="flex h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="divider-b safe-top bg-white dark:bg-zinc-900">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 pt-4 md:px-6">
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label="Back to chats"
            title="Back to chats (Esc)"
          >
            <BackIcon className="size-5" />
          </button>
          <ShieldIcon className="size-5 text-accent-fg" />
          <h1 className="text-lg font-semibold tracking-tight">Admin</h1>
          {me.superAdmin && <Badge tone="amber">Owner</Badge>}
          <span className="flex-1" />
          {callPill}
        </div>
        <nav
          className="no-scrollbar fade-x mx-auto mt-3 flex max-w-6xl gap-1 overflow-x-auto px-4 md:px-6"
          aria-label="Admin sections"
        >
          {tabs.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              aria-current={tab === id ? "page" : undefined}
              className={`shrink-0 border-b-2 px-3 pb-2.5 text-sm font-medium transition ${
                tab === id
                  ? "border-accent text-zinc-900 dark:text-zinc-100"
                  : "border-transparent text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              {label}
              {id === "reports" && openReports > 0 && (
                <span className="ms-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-semibold text-white">
                  {openReports}
                </span>
              )}
            </button>
          ))}
        </nav>
      </header>

      {tab === "conversations" && me.superAdmin ? (
        <OwnerConversations />
      ) : (
        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-6xl px-4 py-6 md:px-6">
            {tab === "overview" && <Overview onOpenUsers={() => setTab("users")} />}
            {tab === "users" && <Users me={me} onToast={setToast} />}
            {tab === "audit" && <AuditLog />}
            {tab === "reports" && <AdminReports onToast={setToast} onCount={setOpenReports} />}
            {tab === "site" && me.superAdmin && <SiteControls onToast={setToast} />}
          </div>
        </main>
      )}

      {toast && (
        <div
          role="status"
          className="pop-in fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white shadow-lg dark:bg-white dark:text-zinc-900"
        >
          <CheckIcon className="size-4 text-emerald-400 dark:text-emerald-600" />
          {toast}
        </div>
      )}
    </div>
  );
}

// ---------- Overview ----------
