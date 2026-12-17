// Same brand family as apps/portal (see apps/portal/src/app/globals.css) --
// sand/gold accent, Bebas Neue display + Barlow body + Space Mono technical.
// Two palettes now (see theme-context.tsx for the provider that picks
// between them): light, warmed up with a richer gold accent, and a dark
// "hero" palette built around the real Looni mark's black + gold.
//
// `black`/`white` are deliberately fixed literals in BOTH palettes -- a
// few places use them as a literal dark/light fill (Button's primary
// background, a video placeholder), not as text that should invert with
// the theme. Anything that actually means "heading/body text" uses
// `textPrimary`/`textMuted` instead, which do flip.

export interface Colors {
  background: string;
  backgroundAlt: string;
  surface: string;
  surfaceRaised: string;
  black: string;
  textPrimary: string;
  textMuted: string;
  textOnSand: string;
  sand: string;
  sandDark: string;
  sandLight: string;
  sandSurface: string;
  skin: string;
  skinBorder: string;
  border: string;
  borderStrong: string;
  success: string;
  successSurface: string;
  error: string;
  errorSurface: string;
  /** Transient "heads up" states (connecting, waiting). Not the brand gold. */
  warning: string;
  warningSurface: string;
  recording: string;
  accent: string;
  accentSurface: string;
  white: string;
  /** Dark backdrop for camera frames and the 3D glove, in both themes. */
  stage: string;
  stageText: string;
}

export const lightColors: Colors = {
  background: "#FAF4E6",
  backgroundAlt: "#F0E6D2",
  surface: "#FFFFFF",
  surfaceRaised: "#FFFDF8",
  black: "#1A1712",
  textPrimary: "#1A1712",
  textMuted: "#6B655B",
  textOnSand: "#1A1712",
  sand: "#B89C72",
  sandDark: "#7A4E14",
  sandLight: "#D4B98A",
  sandSurface: "#F1E7D5",
  skin: "#B6936C",
  skinBorder: "#9C7850",
  border: "rgba(138, 111, 74, 0.16)",
  borderStrong: "rgba(138, 111, 74, 0.32)",
  success: "#1E7A3C",
  successSurface: "#E8F4EC",
  error: "#B42318",
  errorSurface: "#FDECEA",
  warning: "#A15C07",
  warningSurface: "#FCF0DC",
  recording: "#DC2626",
  // The brand gold (sampled from the real Looni mark), darkened here for
  // contrast against a light background -- see sandDark/sandSurface for
  // the earlier, softer accent family this supplements.
  accent: "#B4850F",
  accentSurface: "#F4E4B8",
  white: "#FFFFFF",
  stage: "#171512",
  stageText: "#A79A82",
};

export const darkColors: Colors = {
  background: "#141210",
  backgroundAlt: "#1C1A16",
  surface: "#1F1D18",
  surfaceRaised: "#262318",
  black: "#1A1712",
  textPrimary: "#F0EAD9",
  textMuted: "#A79A82",
  textOnSand: "#1A1712",
  sand: "#C9A227",
  sandDark: "#E2C044",
  sandLight: "#8A6F2E",
  sandSurface: "#2A2416",
  skin: "#4A3B26",
  skinBorder: "#6B5636",
  border: "rgba(226, 192, 68, 0.16)",
  borderStrong: "rgba(226, 192, 68, 0.32)",
  success: "#3DDC73",
  successSurface: "#16301F",
  error: "#F2605B",
  errorSurface: "#3A1A1A",
  warning: "#E5A54B",
  warningSurface: "#3A2414",
  recording: "#F2605B",
  // The real logo gold, at full strength -- this is the hero color dark
  // mode is built around.
  accent: "#E2C044",
  accentSurface: "#3A3014",
  white: "#FFFFFF",
  stage: "#171512",
  stageText: "#A79A82",
};

// Kept as a static default so any file not yet reading from useTheme()
// still renders (light palette) rather than breaking outright.
export const colors: Colors = lightColors;

export const fonts = {
  display: "BebasNeue_400Regular",
  body: "Barlow_400Regular",
  bodyMedium: "Barlow_500Medium",
  bodySemiBold: "Barlow_600SemiBold",
  bodyBold: "Barlow_700Bold",
  technical: "SpaceMono_400Regular",
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radii = {
  sm: 8,
  md: 14,
  lg: 20,
  pill: 999,
} as const;

export const shadow = {
  card: {
    shadowColor: "#8A6F4A",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 3,
  },
} as const;
