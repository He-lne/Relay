import { FONTS, type FontName, type Me } from "../../../shared/types";
import {
  useSettingSaver,
  useLiveSetting,
  SectionTitle,
  Slider,
  Segmented,
  ToggleRow,
  StatusLine,
} from "./settingsShared";
import { AppearancePreview } from "./AppearanceTab";

export function ChatsTab({ me, onMeUpdated }: { me: Me; onMeUpdated: (me: Me) => void }) {
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  const setMessageSize = useLiveSetting(me, onMeUpdated, "messageSize", save);
  const setUiScale = useLiveSetting(me, onMeUpdated, "uiScale", save);
  const setRadius = useLiveSetting(me, onMeUpdated, "bubbleRadius", save);

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <AppearancePreview me={me} />

      <section className="space-y-5">
        <SectionTitle title="Text" />
        <Slider label="Message text size" value={s.messageSize} min={12} max={22} unit="px" onChange={setMessageSize} />
        <Slider
          label="App size"
          hint="Makes everything bigger or smaller."
          value={s.uiScale}
          min={85}
          max={125}
          step={5}
          unit="%"
          onChange={setUiScale}
        />
        <div>
          <p className="mb-2 text-sm font-medium">Font</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Font">
            {(Object.entries(FONTS) as [FontName, (typeof FONTS)[FontName]][]).map(([id, f]) => (
              <button
                key={id}
                role="radio"
                aria-checked={s.font === id}
                onClick={() => save({ font: id })}
                className={`rounded-xl px-3 py-2.5 text-start ring-1 transition ${s.font === id ? "bg-accent/10 ring-2 ring-accent" : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"}`}
                style={{ fontFamily: f.stack }}
              >
                <span className="block text-lg leading-tight">Aa</span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400">{f.label}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="space-y-5">
        <SectionTitle title="Layout" />
        <Slider label="Bubble corners" value={s.bubbleRadius} min={4} max={24} unit="px" onChange={setRadius} />
        <Segmented
          label="Spacing"
          value={s.density}
          options={[
            ["compact", "Compact"],
            ["comfortable", "Comfortable"],
            ["spacious", "Spacious"],
          ]}
          onPick={(v) => save({ density: v })}
        />
        <Segmented
          label="Chat width (big screens)"
          value={s.chatWidth}
          options={[
            ["narrow", "Narrow"],
            ["normal", "Normal"],
            ["wide", "Wide"],
          ]}
          onPick={(v) => save({ chatWidth: v })}
        />
        <Segmented
          label="Time format"
          value={s.timeFormat}
          options={[
            ["auto", "Automatic"],
            ["12h", "12-hour"],
            ["24h", "24-hour"],
          ]}
          onPick={(v) => save({ timeFormat: v })}
        />
      </section>

      <section className="space-y-4">
        <SectionTitle title="Messages" />
        <ToggleRow
          title="Big emoji"
          description="Messages of just 1 to 3 emoji are shown large, without a bubble."
          checked={s.bigEmoji}
          onChange={() => save({ bigEmoji: !s.bigEmoji })}
        />
        <ToggleRow
          title="Link previews"
          description="Show the title of web pages people send. Fetched by our server, so the site never sees your IP. Never in secret chats."
          checked={s.linkPreviews}
          onChange={() => save({ linkPreviews: !s.linkPreviews })}
        />
        <ToggleRow
          title="Enter sends the message"
          description={
            s.enterToSend
              ? "Shift+Enter adds a new line. (On phones, use the send button.)"
              : "Enter adds a new line; Ctrl+Enter (⌘+Enter on Mac) sends."
          }
          checked={s.enterToSend}
          onChange={() => save({ enterToSend: !s.enterToSend })}
        />
      </section>

      <section className="space-y-4">
        <SectionTitle title="Chat list" />
        <ToggleRow
          title="Message previews"
          description="Show the last message under each chat."
          checked={s.listPreviews}
          onChange={() => save({ listPreviews: !s.listPreviews })}
        />
        <ToggleRow
          title={`"Online now" row`}
          description="Friends who are online, at the top of your chats."
          checked={s.showOnlineRow}
          onChange={() => save({ showOnlineRow: !s.showOnlineRow })}
        />
      </section>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Small building blocks ----------
