import { LOCALES, LOCALE_NAMES, useLocale, useT, type Locale } from "./index";

/** The language control for the settings page: one radio per language, each in its own script. */
export function LanguagePicker({ onChange }: { onChange?: (locale: Locale) => void }) {
  const t = useT();
  const { locale, set, arabicDigits, setArabicDigits } = useLocale();
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1 text-sm font-medium">{t("language.label")}</legend>
        <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">{t("language.hint")}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {LOCALES.map((l) => (
            <label
              key={l}
              className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2.5 text-sm font-medium transition has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/30 ${
                locale === l
                  ? "border-accent bg-accent/10"
                  : "border-zinc-200 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              <input
                type="radio"
                name="language"
                value={l}
                checked={locale === l}
                onChange={() => void set(l).then(() => onChange?.(l))}
                className="size-4 accent-[var(--color-accent)]"
              />
              <span lang={l} dir={l === "ar" ? "rtl" : "ltr"}>
                {LOCALE_NAMES[l]}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {locale === "ar" && (
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={arabicDigits}
            onChange={(e) => setArabicDigits(e.target.checked)}
            className="mt-0.5 size-4 accent-[var(--color-accent)]"
          />
          <span>
            <span className="block font-medium">{t("language.arabicDigits")}</span>
            <span className="block text-xs text-zinc-500 dark:text-zinc-400">{t("language.arabicDigits.hint")}</span>
          </span>
        </label>
      )}
    </div>
  );
}
