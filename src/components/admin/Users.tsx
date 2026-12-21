import { useCallback, useEffect, useMemo, useState } from "react";
import { type AdminUser, type Me } from "../../../shared/types";
import { api } from "../../lib/api";
import { formatDateTime, formatRelative } from "../../lib/format";
import { Avatar, PlusIcon, SearchIcon } from "../ui";
import { errorMessage, card, Badge, CenteredSpinner, ErrorBox } from "./adminShared";
import { UserDialog } from "./UserDialog";

type UserFilter = "all" | "online" | "admins" | "suspended";

type UserSort = "newest" | "active" | "messages" | "name";

export function Users({ me, onToast }: { me: Me; onToast: (msg: string) => void }) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminUser | "new" | null>(null);
  const [filter, setFilter] = useState<UserFilter>("all");
  const [sort, setSort] = useState<UserSort>("newest");

  const load = useCallback(async (q: string) => {
    try {
      const { users } = await api.admin.users(q);
      setUsers(users);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => load(query.trim()), query ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [query, load]);

  function onSaved(user: AdminUser | null, message: string) {
    setEditing(null);
    onToast(message);
    if (user) setUsers((prev) => (prev ? prev.map((u) => (u.id === user.id ? user : u)) : [user]));
    load(query.trim());
  }

  const counts = useMemo(
    () => ({
      all: users?.length ?? 0,
      online: users?.filter((u) => u.online).length ?? 0,
      admins: users?.filter((u) => u.role === "admin").length ?? 0,
      suspended: users?.filter((u) => u.suspendedAt).length ?? 0,
    }),
    [users],
  );

  const shown = useMemo(() => {
    if (!users) return null;
    const list = users.filter((u) =>
      filter === "online"
        ? u.online
        : filter === "admins"
          ? u.role === "admin"
          : filter === "suspended"
            ? !!u.suspendedAt
            : true,
    );
    const by: Record<UserSort, (a: AdminUser, b: AdminUser) => number> = {
      newest: (a, b) => b.createdAt - a.createdAt,
      active: (a, b) => Number(b.online) - Number(a.online) || (b.lastLoginAt ?? 0) - (a.lastLoginAt ?? 0),
      messages: (a, b) => b.messageCount - a.messageCount,
      name: (a, b) => a.displayName.localeCompare(b.displayName),
    };
    return [...list].sort(by[sort]);
  }, [users, filter, sort]);

  const chips: [UserFilter, string][] = [
    ["all", "All"],
    ["online", "Online"],
    ["admins", "Admins"],
    ["suspended", "Suspended"],
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-80">
          <SearchIcon className="pointer-events-none absolute top-1/2 start-3 size-4 -translate-y-1/2 text-zinc-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or username"
            aria-label="Search users"
            className="w-full rounded-xl border border-zinc-200 bg-white py-2.5 pe-3 ps-9 text-sm outline-none transition placeholder:text-zinc-400 focus:border-accent focus:ring-4 focus:ring-accent/15 dark:border-zinc-800 dark:bg-zinc-900"
          />
        </div>
        <button
          onClick={() => setEditing("new")}
          className="flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink shadow-sm transition hover:opacity-90"
        >
          <PlusIcon className="size-4" />
          New user
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter users">
          {chips.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition ${
                filter === id
                  ? "bg-accent/10 text-accent-fg ring-accent/30"
                  : "bg-white text-zinc-600 ring-zinc-200 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800 dark:hover:bg-zinc-800"
              }`}
            >
              {id === "online" && <span className="size-2 rounded-full bg-emerald-500" />}
              {label}
              <span className="text-xs tabular-nums opacity-70">{counts[id]}</span>
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
          Sort
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as UserSort)}
            className="rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-sm text-zinc-800 outline-none focus:border-accent dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="newest">Newest</option>
            <option value="active">Recently active</option>
            <option value="messages">Most messages</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      {error ? (
        <ErrorBox message={error} />
      ) : !shown ? (
        <CenteredSpinner />
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-zinc-500">No users found.</p>
      ) : (
        <div className={`${card} overflow-hidden`}>
          <div className="hidden grid-cols-[minmax(0,2fr)_1fr_1fr_90px_80px_72px] gap-4 border-b border-zinc-200 px-5 py-3 text-xs font-medium tracking-wide text-zinc-500 uppercase md:grid dark:border-zinc-800">
            <span>User</span>
            <span>Joined</span>
            <span>Last login</span>
            <span className="text-end">Messages</span>
            <span className="text-end">Devices</span>
            <span />
          </div>
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {shown.map((u) => (
              <li
                key={u.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 transition hover:bg-zinc-50/60 md:grid-cols-[minmax(0,2fr)_1fr_1fr_90px_80px_72px] md:px-5 dark:hover:bg-zinc-800/30"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={u.displayName} seed={u.id} user={u} size="sm" online={u.online} />
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      <span className="truncate">{u.displayName}</span>
                      {u.id === me.id && <Badge tone="zinc">You</Badge>}
                      {u.superAdmin && <Badge tone="amber">Owner</Badge>}
                      {u.role === "admin" && !u.superAdmin && <Badge tone="indigo">Admin</Badge>}
                      {u.suspendedAt && <Badge tone="red">Suspended</Badge>}
                    </p>
                    <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                      <bdi>@{u.username}</bdi>
                      {u.online && <span className="text-emerald-600 dark:text-emerald-400"> · online</span>}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setEditing(u)}
                  className="col-start-2 row-span-2 rounded-lg px-3 py-1.5 text-sm font-medium text-accent-fg transition hover:bg-accent/10 md:col-start-6 md:row-start-1 md:row-span-1 md:justify-self-end"
                >
                  Edit
                </button>
                <p className="col-start-1 row-start-2 ps-11 text-xs text-zinc-500 md:hidden dark:text-zinc-400">
                  {u.messageCount.toLocaleString()} messages · last login{" "}
                  {u.lastLoginAt ? formatRelative(u.lastLoginAt) : "never"}
                </p>
                <span
                  className="hidden text-sm text-zinc-600 md:col-start-2 md:row-start-1 md:block dark:text-zinc-400"
                  title={formatDateTime(u.createdAt)}
                >
                  {formatRelative(u.createdAt)}
                </span>
                <span
                  className="hidden text-sm text-zinc-600 md:col-start-3 md:row-start-1 md:block dark:text-zinc-400"
                  title={u.lastLoginAt ? formatDateTime(u.lastLoginAt) : undefined}
                >
                  {u.lastLoginAt ? formatRelative(u.lastLoginAt) : "Never"}
                </span>
                <span className="hidden text-end text-sm tabular-nums md:col-start-4 md:row-start-1 md:block">
                  {u.messageCount.toLocaleString()}
                </span>
                <span className="hidden text-end text-sm tabular-nums md:col-start-5 md:row-start-1 md:block">
                  {u.activeSessions}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {editing && (
        <UserDialog
          me={me}
          user={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}
