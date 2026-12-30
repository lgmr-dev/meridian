import { createContext, useContext, useState, useEffect, useCallback } from "react";
import {
  applyLang,
  applyCurrency,
  registerI18nRerender,
  detectLang,
  detectCurrency,
} from "../i18n";
import usePersistedState from "./usePersistedState";

const I18nContext = createContext({
  lang: "en",
  setLang: () => {},
  currency: "USD",
  setCurrency: () => {},
});

export function I18nProvider({ children }) {
  const [lang, setLang] = usePersistedState("meridian:lang", detectLang());
  const [currency, setCurrency] = usePersistedState("meridian:currency", detectCurrency());
  const [, setTick] = useState(0);

  const forceRerender = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    registerI18nRerender(forceRerender);
    return () => registerI18nRerender(null);
  }, [forceRerender]);

  useEffect(() => {
    applyLang(lang);
  }, [lang]);

  useEffect(() => {
    applyCurrency(currency);
  }, [currency]);

  return (
    <I18nContext.Provider value={{ lang, setLang, currency, setCurrency }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
