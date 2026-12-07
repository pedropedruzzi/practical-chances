import { Languages } from 'lucide-react';
import { LOCALES, useLocale, useT, type Locale } from '@/i18n/index.ts';

/** Language picker: a native select, so it scales to more languages without a menu component. */
export function LanguageSelect() {
  const locale = useLocale((s) => s.locale);
  const setLocale = useLocale((s) => s.setLocale);
  const t = useT();
  return (
    <label className="flex items-center gap-1 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent" title={t.app.language}>
      <Languages className="size-4" />
      <select
        aria-label={t.app.language}
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale)}
        className="h-8 cursor-pointer bg-transparent text-foreground outline-none"
      >
        {(Object.keys(LOCALES) as Locale[]).map((l) => (
          <option key={l} value={l} className="bg-popover">
            {LOCALES[l].label}
          </option>
        ))}
      </select>
    </label>
  );
}
