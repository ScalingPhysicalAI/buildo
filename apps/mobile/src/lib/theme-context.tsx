// Resolves which color palette is active: "system" follows the phone's own
// light/dark setting live (Appearance.addChangeListener), "light"/"dark"
// are an explicit manual override the user picked in Settings. The
// override is all that's persisted -- "system" is simply the absence of
// one, so a fresh install always starts out matching the phone.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Appearance } from "react-native";

import { darkColors, lightColors, type Colors } from "../theme";

export type ThemePreference = "system" | "light" | "dark";
type ResolvedMode = "light" | "dark";

const PREFERENCE_KEY = "looni.theme.mode";

interface ThemeState {
  colors: Colors;
  mode: ResolvedMode;
  preference: ThemePreference;
  setPreference: (pref: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeState | null>(null);

function toResolvedMode(scheme: ReturnType<typeof Appearance.getColorScheme>): ResolvedMode {
  return scheme === "dark" ? "dark" : "light";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>("system");
  const [systemScheme, setSystemScheme] = useState<ResolvedMode>(() => toResolvedMode(Appearance.getColorScheme()));

  useEffect(() => {
    AsyncStorage.getItem(PREFERENCE_KEY).then((raw) => {
      if (raw === "light" || raw === "dark") setPreferenceState(raw);
    });
  }, []);

  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme }) => {
      setSystemScheme(toResolvedMode(colorScheme));
    });
    return () => sub.remove();
  }, []);

  function setPreference(pref: ThemePreference) {
    setPreferenceState(pref);
    if (pref === "system") {
      AsyncStorage.removeItem(PREFERENCE_KEY).catch(() => undefined);
    } else {
      AsyncStorage.setItem(PREFERENCE_KEY, pref).catch(() => undefined);
    }
  }

  const mode: ResolvedMode = preference === "system" ? systemScheme : preference;
  const colors = useMemo(() => (mode === "dark" ? darkColors : lightColors), [mode]);

  return (
    <ThemeContext.Provider value={{ colors, mode, preference, setPreference }}>{children}</ThemeContext.Provider>
  );
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}
