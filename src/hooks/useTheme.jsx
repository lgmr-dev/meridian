import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { applyTheme, normalizeTheme, registerRerender } from "../theme";
import usePersistedState from "./usePersistedState";

const ThemeContext = createContext({ themeName: "rose-pine", setThemeName: () => {} });

export function ThemeProvider({ children }) {
  const [storedThemeName, setStoredThemeName] = usePersistedState("meridian:theme", "rose-pine");
  const [, setTick] = useState(0);
  const themeName = normalizeTheme(storedThemeName);

  const forceRerender = useCallback(() => setTick((t) => t + 1), []);
  const setThemeName = useCallback(
    (name) => {
      const normalized = normalizeTheme(name);
      applyTheme(normalized);
      setStoredThemeName(normalized);
    },
    [setStoredThemeName]
  );

  useEffect(() => {
    registerRerender(forceRerender);
    return () => registerRerender(null);
  }, [forceRerender]);

  useEffect(() => {
    const normalized = normalizeTheme(storedThemeName);
    if (normalized !== storedThemeName) {
      setThemeName(normalized);
      return;
    }
    applyTheme(normalized);
  }, [storedThemeName, setThemeName]);

  return (
    <ThemeContext.Provider value={{ themeName, setThemeName }}>{children}</ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
