// src/theme.jsx
// System, light or dark. The colours themselves live in src/ledger.css, keyed
// by data-theme on <html>; this module holds the choice, follows the phone's
// appearance for System, and writes data-theme.
// The ids stay whitepaperLight and whitepaperDark because saved settings hold
// them, and the ids from earlier builds map onto the two.
import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { setNativeBarStyle } from "./native";

// Follow the phone's light or dark appearance, live.
export const SYSTEM_THEME = "system";

// The two fixed themes.
export const PRIMARY_THEMES = ["whitepaperLight", "whitepaperDark"];

// What Settings offers, in order.
export const THEME_CHOICES = [SYSTEM_THEME, ...PRIMARY_THEMES];

// `bg` and `text` repeat --bg and --ink from ledger.css for script that needs
// a colour value rather than a variable.
const LIGHT = { id: "whitepaperLight", mode: "light", label: "Paper", desc: "Light", bg: "#FAF9F6", text: "#1A1A1A" };
const DARK = { id: "whitepaperDark", mode: "dark", label: "Negative", desc: "Dark", bg: "#141412", text: "#F1EEE7" };

export const THEMES = {
  whitepaperLight: LIGHT,
  whitepaperDark: DARK,
  // Ids saved by earlier builds.
  instrument: DARK,
  instrumentLight: LIGHT,
  terminal: DARK,
};

const DARK_QUERY = "(prefers-color-scheme: dark)";

function darkQuery() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : null;
}

export function systemPrefersDark() {
  return Boolean(darkQuery()?.matches);
}

function subscribeToSystem(onChange) {
  const query = darkQuery();
  if (!query) return () => {};
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }
  query.addListener?.(onChange);
  return () => query.removeListener?.(onChange);
}

// The phone's appearance, updated when it changes.
export function useSystemDark() {
  return useSyncExternalStore(subscribeToSystem, systemPrefersDark, () => false);
}

// The theme to paint for a choice. System, or a choice this build doesn't
// know, follows the phone.
export function resolveTheme(choice, systemDark) {
  if (choice !== SYSTEM_THEME && THEMES[choice]) return THEMES[choice];
  return systemDark ? DARK : LIGHT;
}

// The account's choice is also kept on this device, so a cold start paints
// it before the account loads. One key for the device, naming the account it
// came from. It is forgotten when the device signs out, so the sign-in
// screens follow the phone.
const DEVICE_THEME_KEY = "ovt-theme-v1";

export function deviceTheme() {
  try {
    const kept = JSON.parse(localStorage.getItem(DEVICE_THEME_KEY) || "null");
    return typeof kept?.theme === "string" && (kept.theme === SYSTEM_THEME || THEMES[kept.theme]) ? kept.theme : null;
  } catch {
    return null;
  }
}

export function rememberDeviceTheme(owner, theme) {
  if (!owner || typeof theme !== "string") return;
  try { localStorage.setItem(DEVICE_THEME_KEY, JSON.stringify({ owner, theme })); } catch { /* the account still has it */ }
}

export function forgetDeviceTheme() {
  try { localStorage.removeItem(DEVICE_THEME_KEY); } catch { /* storage unavailable */ }
}

const ThemeContext = createContext(null);

// `themeId` is the choice: System or one of THEMES.
export function ThemeProvider({ children, themeId = "whitepaperLight" }) {
  const systemDark = useSystemDark();
  const C = resolveTheme(themeId, systemDark);
  // data-switching is held for one frame so nothing transitions because the
  // theme changed.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-switching", "");
    root.setAttribute("data-theme", C.mode);
    // The painted theme can differ from the phone's appearance, so every
    // theme-color tag, whatever its media query, takes the painted colour.
    document.head.querySelectorAll('meta[name="theme-color"]').forEach(tag => { tag.content = C.bg; });
    setNativeBarStyle(C.mode); // the iPhone app's status bar; nothing in a browser
    const frame = requestAnimationFrame(() => root.removeAttribute("data-switching"));
    return () => { cancelAnimationFrame(frame); root.removeAttribute("data-switching"); };
  }, [C.mode, C.bg]);
  return <ThemeContext.Provider value={{ C, themeId }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
