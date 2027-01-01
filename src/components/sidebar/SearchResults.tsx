import { type User } from "../../../shared/types";
import { useT } from "../../i18n";
import { Avatar, Spinner } from "../ui";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SearchResults({
  results,
  searching,
  opening,
  onPick,
  query = "",
  emailOpening = false,
  onPickEmail,
}: {
  results: User[];
  searching: boolean;
  opening: string | null;
  onPick: (u: User) => void;
  query?: string;
  emailOpening?: boolean;
  onPickEmail?: (email: string) => void;
}) {
  const t = useT();
  const email = query.trim();
  const isEmail = EMAIL_RE.test(email);

  return (
    <>
      {isEmail && onPickEmail && (
        <div className="mb-2">
          <p className="px-3 pt-1 pb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
            邮箱聊天
          </p>
          <button
            onClick={() => onPickEmail(email)}
            disabled={emailOpening}
            className="row-pad flex w-full items-center gap-3 rounded-xl px-3 text-start transition hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800/70"
          >
            <span className="avatar-shape flex size-10 shrink-0 items-center justify-center bg-accent/15 text-accent-fg">
              ✉️
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">通过邮箱开始聊天</p>
              <p className="truncate text-sm text-muted">
                <bdi dir="ltr">{email}</bdi>
              </p>
            </div>
            {emailOpening && <Spinner className="size-4 text-muted" />}
          </button>
        </div>
      )}

      <p className="px-3 pt-1 pb-2 text-xs font-medium tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
        {t("sidebar.section.people")}
      </p>
      {searching && results.length === 0 ? (
        <div className="flex justify-center py-8 text-muted">
          <Spinner className="size-5" />
        </div>
      ) : results.length === 0 ? (
        !isEmail && <p className="px-4 py-6 text-center text-sm text-muted">{t("sidebar.search.noUsers")}</p>
      ) : (
        <ul className="space-y-0.5">
          {results.map((u) => (
            <li key={u.id}>
              <button
                onClick={() => onPick(u)}
                disabled={opening !== null}
                className="row-pad flex w-full items-center gap-3 rounded-xl px-3 text-start transition hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800/70"
              >
                <Avatar name={u.displayName} seed={u.id} user={u} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{u.displayName}</p>
                  <p className="truncate text-sm text-muted">
                    <bdi dir="ltr">@{u.username}</bdi>
                  </p>
                </div>
                {opening === u.id && <Spinner className="size-4 text-muted" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
