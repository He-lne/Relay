import { type User } from "../../../shared/types";
import { Avatar, Spinner } from "../ui";

export function SearchResults({
  results,
  searching,
  opening,
  onPick,
}: {
  results: User[];
  searching: boolean;
  opening: string | null;
  onPick: (u: User) => void;
}) {
  return (
    <>
      <p className="px-3 pt-1 pb-2 text-xs font-medium tracking-wide text-zinc-400 uppercase">People</p>
      {searching && results.length === 0 ? (
        <div className="flex justify-center py-8 text-zinc-400">
          <Spinner className="size-5" />
        </div>
      ) : results.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">No users found.</p>
      ) : (
        <ul className="space-y-0.5">
          {results.map((u) => (
            <li key={u.id}>
              <button
                onClick={() => onPick(u)}
                disabled={opening !== null}
                className="row-pad flex w-full items-center gap-3 rounded-xl px-3 text-left transition hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800/70"
              >
                <Avatar name={u.displayName} seed={u.id} user={u} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{u.displayName}</p>
                  <p className="truncate text-sm text-zinc-500 dark:text-zinc-400">@{u.username}</p>
                </div>
                {opening === u.id && <Spinner className="size-4 text-zinc-400" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
