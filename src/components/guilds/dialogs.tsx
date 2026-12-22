/** Create server, join with code, invite, server settings (roles), channel permissions. */
export function CreateGuildDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  return <div data-stub onClick={() => (onClose(), onCreated(""))} />;
}
export function JoinGuildDialog({ code, onClose, onJoined }: { code?: string; onClose: () => void; onJoined: (id: string) => void }) {
  return <div data-stub onClick={() => (onClose(), onJoined(code ?? ""))} />;
}
export function InviteGuildDialog({ onClose }: { onClose: () => void }) {
  return <div data-stub onClick={onClose} />;
}
export function GuildSettingsDialog({ onClose }: { onClose: () => void }) {
  return <div data-stub onClick={onClose} />;
}
export function ChannelPermissionsDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  return <div data-stub data-c={channelId} onClick={onClose} />;
}
