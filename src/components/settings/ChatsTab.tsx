import { FONTS, type FontName, type Me } from "../../../shared/types";
import { useDynamicT } from "../../i18n";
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
  const t = useDynamicT();
  const { save, error } = useSettingSaver(me, onMeUpdated);
  const s = me.settings;
  const setMessageSize = useLiveSetting(me, onMeUpdated, "messageSize", save);
  const setUiScale = useLiveSetting(me, onMeUpdated, "uiScale", save);
  const setRadius = useLiveSetting(me, onMeUpdated, "bubbleRadius", save);

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <AppearancePreview me={me} />

      <section className="space-y-5">
        <SectionTitle title={t("tab.chats.text")} />
        <Slider
          label={t("settings.messageSize.label")}
          value={s.messageSize}
          min={12}
          max={22}
          unit="px"
          onChange={setMessageSize}
        />
        <Slider
          label={t("settings.uiScale.label")}
          hint={t("settings.uiScale.help")}
          value={s.uiScale}
          min={85}
          max={125}
          step={5}
          unit="%"
          onChange={setUiScale}
        />
        <div>
          <p className="mb-2 text-sm font-medium">{t("settings.font.label")}</p>
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-3"
            role="radiogroup"
            aria-label={t("settings.font.label")}
          >
            {(Object.entries(FONTS) as [FontName, (typeof FONTS)[FontName]][]).map(([id, f]) => (
              <button
                key={id}
                role="radio"
                aria-checked={s.font === id}
                onClick={() => save({ font: id })}
                className={`rounded-xl px-3 py-2.5 text-start ring-1 transition ${s.font === id ? "bg-accent/10 ring-2 ring-accent" : "ring-zinc-200 hover:bg-zinc-50 dark:ring-zinc-700 dark:hover:bg-zinc-800"}`}
                style={{ fontFamily: f.stack }}
              >
                <span className="block text-lg leading-tight" aria-hidden="true">
                  {t("tab.fontSample")}
                </span>
                <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                  {t(`settings.font.option.${id}`)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="space-y-5">
        <SectionTitle title={t("tab.chats.layout")} />
        <Slider
          label={t("settings.bubbleRadius.label")}
          value={s.bubbleRadius}
          min={4}
          max={24}
          unit="px"
          onChange={setRadius}
        />
        <Segmented
          label={t("settings.density.label")}
          value={s.density}
          options={[
            ["compact", t("settings.density.option.compact")],
            ["comfortable", t("settings.density.option.comfortable")],
            ["spacious", t("settings.density.option.spacious")],
          ]}
          onPick={(v) => save({ density: v })}
        />
        <Segmented
          label={t("settings.chatWidth.label")}
          value={s.chatWidth}
          options={[
            ["narrow", t("settings.chatWidth.option.narrow")],
            ["normal", t("settings.chatWidth.option.normal")],
            ["wide", t("settings.chatWidth.option.wide")],
          ]}
          onPick={(v) => save({ chatWidth: v })}
        />
        <Segmented
          label={t("settings.timeFormat.label")}
          value={s.timeFormat}
          options={[
            ["auto", t("settings.timeFormat.option.auto")],
            ["12h", t("settings.timeFormat.option.12h")],
            ["24h", t("settings.timeFormat.option.24h")],
          ]}
          onPick={(v) => save({ timeFormat: v })}
        />
      </section>

      <section className="space-y-4">
        <SectionTitle title={t("tab.chats.messages")} />
        <ToggleRow
          title={t("settings.bigEmoji.label")}
          description={t("tab.chats.bigEmojiHelp")}
          checked={s.bigEmoji}
          onChange={() => save({ bigEmoji: !s.bigEmoji })}
        />
        <ToggleRow
          title={t("settings.linkPreviews.label")}
          description={t("tab.chats.linkPreviewsHelp")}
          checked={s.linkPreviews}
          onChange={() => save({ linkPreviews: !s.linkPreviews })}
        />
        <ToggleRow
          title={t("tab.chats.enterTitle")}
          description={s.enterToSend ? t("tab.chats.enterOn") : t("tab.chats.enterOff")}
          checked={s.enterToSend}
          onChange={() => save({ enterToSend: !s.enterToSend })}
        />
      </section>

      <section className="space-y-4">
        <SectionTitle title={t("tab.chats.list")} />
        <ToggleRow
          title={t("tab.chats.previews")}
          description={t("settings.listPreviews.help")}
          checked={s.listPreviews}
          onChange={() => save({ listPreviews: !s.listPreviews })}
        />
        <ToggleRow
          title={t("settings.showOnlineRow.label")}
          description={t("tab.chats.onlineRowHelp")}
          checked={s.showOnlineRow}
          onChange={() => save({ showOnlineRow: !s.showOnlineRow })}
        />
      </section>
      {error && <StatusLine status={{ kind: "error", text: error }} />}
    </div>
  );
}

// ---------- Small building blocks ----------
