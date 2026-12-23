// src/ui/shell.jsx
// The top bar belongs to the shell, but the screen inside it knows what it is
// called and where Back goes. A screen one level down says so with
// useTopBar({ title, back, onBack }); the shell shows that until the screen
// unmounts, then returns to the tab's own title.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const ShellContext = createContext(null);

export function ShellProvider({ children }) {
  const [bar, setBar] = useState(null);
  const [action, setAction] = useState(null);
  const value = useMemo(() => ({ bar, setBar, action, setAction }), [bar, action]);
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

// What the current screen asked the top bar to show, or null.
export function useShellBar() {
  return useContext(ShellContext)?.bar || null;
}

// Called by a screen. Pass null (or nothing) to leave the tab's own title.
// Handlers may change every render; only the words decide when to update.
export function useTopBar(bar) {
  const setBar = useContext(ShellContext)?.setBar;
  const handlers = useRef({});
  useEffect(() => { handlers.current = { onBack: bar?.onBack, onClose: bar?.onClose }; });
  const title = bar?.title ?? null;
  const sub = bar?.sub ?? "";
  const back = bar?.back ?? null;
  const close = bar?.close ?? null;
  // Before the paint: on the iPhone Duo a tab's first screen draws its own
  // heading and has no bar, so a bar that came a frame late would push the
  // screen down after it was already showing.
  useLayoutEffect(() => {
    if (!setBar || title == null) return undefined;
    setBar({
      title, sub, back, close,
      onBack: () => handlers.current.onBack?.(),
      onClose: () => handlers.current.onClose?.(),
    });
    return () => setBar(null);
  }, [setBar, title, sub, back, close]);
}

// On the iPhone Duo the strip's large button is always the next thing to do
// (src/duo/Strip.jsx), and the screen that is showing says what that is.
export function useStripAction(action) {
  const setAction = useContext(ShellContext)?.setAction;
  const run = useRef(null);
  useLayoutEffect(() => { run.current = action?.onClick || null; });
  const { icon = null, words = null, label = null, disabled = false } = action || {};
  useLayoutEffect(() => {
    if (!setAction || !words) return undefined;
    setAction({ icon, words, label: label || words, disabled, onClick: () => run.current?.() });
    return () => setAction(null);
  }, [setAction, icon, words, label, disabled]);
}

// What the current screen asked for, or null.
export function useShellAction() {
  return useContext(ShellContext)?.action || null;
}

// Focus follows the screen. Going one level down puts focus on Back or
// Close, so the new screen is announced and its way out is the first thing
// reached. Coming back up puts focus on the screen's title, but only when it
// would otherwise be lost: after a tab press it stays on the tab.
export function useScreenFocus({ title, back, close }) {
  const way = back || close || "";
  const key = `${way}|${title || ""}`;
  const previous = useRef(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = { key, deep: Boolean(way) };
    if (!before || before.key === key) return;
    if (!before.deep && !way) return;
    const bar = document.querySelector(".ovt-app-shell > .top, #main > .screen-title, #main .d-head");
    if (!bar) return;
    if (way) {
      bar.querySelector(".back")?.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (lost) bar.querySelector("h1")?.focus({ preventScroll: true });
  }, [key, way]);
}
