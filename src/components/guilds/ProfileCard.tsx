import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Profile } from "../../../shared/types";
import { ApiError, request } from "../../lib/api";
import { formatDate, useDynamicT } from "../../i18n/core";
import { closeProfileCard, useProfileCard } from "../../lib/guilds/profileCard";
import { useGuilds } from "../../lib/guilds/guildStore";
import { shownName } from "../../lib/guilds/names";
import { liveStatus, useStatusClock } from "../../lib/profileStatus";
import { Avatar, Spinner, XIcon } from "../ui";
import { useDialog } from "../useDialog";
import { MessageContent } from "./MessageContent";
import { ProfileView } from "./ProfileView";

type Load =
  { state: "loading" } | { state: "unavailable" } | { state: "failed" } | { state: "ready"; profile: Profile };

/** Fetches a profile once per open (the members list carries no bio). 404 (blocked or deleted) is a neutral "unavailable". */
function useProfile(userId: string): Load {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    request<{ profile: Profile }>(`/api/users/${encodeURIComponent(userId)}/profile`)
      .then((r) => live && setLoad({ state: "ready", profile: r.profile }))
      .catch((e) => live && setLoad({ state: e instanceof ApiError && e.status === 404 ? "unavailable" : "failed" }));
    return () => {
      live = false;
    };
  }, [userId]);
  return load;
}

const useCompact = () => {
  const [c, setC] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setC(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return c;
};

/** Mounted once by the servers shell. Renders nothing until a member row or an author name opens it. */
export function ProfileCardHost() {
  const open = useProfileCard();
  return open ? <Card key={open.userId} userId={open.userId} rect={open.rect} opener={open.opener} /> : null;
}

function Card({
  userId,
  rect,
  opener,
}: {
  userId: string;
  rect: NonNullable<ReturnType<typeof useProfileCard>>["rect"];
  opener: HTMLElement | null;
}) {
  const t = useDynamicT();
  const dialog = useDialog<HTMLDivElement>(closeProfileCard);
  // Focus goes back to the member row or author name that opened the card (declared after useDialog so it runs last).
  useEffect(
    () => () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    },
    [opener],
  );
  const load = useProfile(userId);
  const user = useGuilds((s) => s.users[userId]);
  const member = useGuilds((s) => s.members.find((m) => m.userId === userId));
  const roles = useGuilds((s) => s.structure?.roles);
  const compact = useCompact();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const box = useRef<HTMLDivElement | null>(null);

  const profile = load.state === "ready" ? load.profile : null;
  // Prefer the freshly fetched fields; fall back to what the members list already carried.
  const src = profile ?? user;
  const now = useStatusClock([src?.statusExpiresAt]);
  const status = liveStatus(src, now);

  useLayoutEffect(() => {
    const el = box.current;
    if (compact || !el || !rect) return;
    const m = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const rtl = document.dir === "rtl";
    const left = rtl ? rect.right - w : rect.left;
    setPos({
      top: Math.min(Math.max(m, rect.bottom + 4), window.innerHeight - h - m),
      left: Math.min(Math.max(m, left), window.innerWidth - w - m),
    });
  }, [compact, rect, load.state]);

  const gone = load.state === "unavailable";
  const name = gone ? t("social.card.unknown") : shownName(user ?? profile ?? undefined, t("social.card.unknown"));
  const dark = document.documentElement.classList.contains("dark");
  const memberRoles = (roles ?? [])
    .filter((r) => member?.roleIds.includes(r.id))
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: r.name, color: r.color }));

  return (
    <div className="fixed inset-0 z-50" onClick={closeProfileCard} data-testid="profile-backdrop">
      <div
        {...dialog}
        ref={(el) => {
          dialog.ref.current = el;
          box.current = el;
        }}
        role="dialog"
        aria-modal="true"
        aria-label={t("social.card.label", { name })}
        onClick={(e) => e.stopPropagation()}
        style={compact ? undefined : { top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
        className={
          "pop-in fixed max-h-[85dvh] overflow-y-auto bg-white shadow-2xl ring-1 ring-zinc-900/10 outline-none dark:bg-zinc-900 dark:ring-white/10 " +
          (compact ? "inset-x-0 bottom-0 rounded-t-3xl" : "w-80 rounded-2xl")
        }
      >
        <button
          type="button"
          onClick={closeProfileCard}
          aria-label={t("social.card.close")}
          className="absolute end-1 top-1 z-10 flex size-11 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500"
        >
          <XIcon className="size-5" />
        </button>
        {gone ? (
          <p role="status" className="p-6 pt-14 text-center text-sm text-zinc-600 dark:text-zinc-300">
            {t("social.card.unavailable")}
          </p>
        ) : load.state === "failed" ? (
          <>
            <ProfileView
              bannerColor={user?.bannerColor}
              accent={user?.profileAccent}
              look={user?.profileLook}
              avatar={<Avatar name={name} seed={userId} size="lg" />}
              name={name}
              alias={user?.nickname ? user.displayName : null}
              username={user?.username ?? ""}
              pronouns={user?.pronouns}
              status={status}
              roles={memberRoles}
              joined={member ? t("social.card.joined", { date: formatDate(member.joinedAt) }) : null}
              dark={dark}
            />
            <p role="status" className="px-4 pb-4 text-xs text-zinc-600 dark:text-zinc-300">
              {t("social.card.failed")}
            </p>
          </>
        ) : (
          <ProfileView
            bannerColor={src?.bannerColor}
            accent={src?.profileAccent}
            look={src?.profileLook}
            avatar={
              <Avatar
                name={name}
                seed={userId}
                size="lg"
                user={profile ? { id: profile.id, avatarVersion: profile.avatarVersion } : null}
              />
            }
            name={name}
            alias={user?.nickname ? (profile?.displayName ?? user.displayName) : null}
            username={profile?.username ?? user?.username ?? ""}
            pronouns={src?.pronouns}
            status={status}
            bio={
              load.state === "loading" ? (
                <p role="status" className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300">
                  <Spinner className="size-4" /> {t("social.card.loading")}
                </p>
              ) : profile?.bio ? (
                <MessageContent text={profile.bio} plainMentions />
              ) : null
            }
            roles={memberRoles}
            joined={member ? t("social.card.joined", { date: formatDate(member.joinedAt) }) : null}
            dark={dark}
          />
        )}
      </div>
    </div>
  );
}
