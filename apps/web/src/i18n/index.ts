import { create } from 'zustand';
import { en } from './en.ts';
import { ptBR } from './pt-BR.ts';

/** Same shape as the English catalog, with strings and functions widened, so every locale must provide every key. */
type Widen<T> = T extends string ? string : T extends (...args: infer A) => infer R ? (...args: A) => R : { [K in keyof T]: Widen<T[K]> };
export type Messages = Widen<typeof en>;

export type Locale = 'en' | 'pt-BR';

/** Adding a language: write a catalog typed as Messages and list it here. */
export const LOCALES: Record<Locale, { label: string; messages: Messages }> = {
  en: { label: 'English', messages: en },
  'pt-BR': { label: 'Português (Brasil)', messages: ptBR },
};

const STORAGE_KEY = 'pc-locale';

function initialLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && saved in LOCALES) return saved as Locale;
  // First visit: follow the browser (any Portuguese goes to pt-BR, the only Portuguese catalog).
  for (const lang of navigator.languages ?? [navigator.language]) {
    if (lang in LOCALES) return lang as Locale;
    if (lang.toLowerCase().startsWith('pt')) return 'pt-BR';
    if (lang.toLowerCase().startsWith('en')) return 'en';
  }
  return 'en';
}

export const useLocale = create<{ locale: Locale; setLocale(l: Locale): void }>((set) => ({
  locale: initialLocale(),
  setLocale: (locale) => {
    localStorage.setItem(STORAGE_KEY, locale);
    document.documentElement.lang = locale;
    set({ locale });
  },
}));
document.documentElement.lang = useLocale.getState().locale;

/** Messages of the current locale; the component re-renders when the language changes. */
export function useT(): Messages {
  return LOCALES[useLocale((s) => s.locale)].messages;
}

/** Messages of the current locale, outside components (errors, validation). Read at call time. */
export function t(): Messages {
  return LOCALES[useLocale.getState().locale].messages;
}
