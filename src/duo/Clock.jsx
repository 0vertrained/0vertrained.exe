// src/duo/Clock.jsx
// The clock the iPhone Duo turns into while you rest or run intervals, and
// the ink behind it. Ink fills the phone when the clock starts and drains as
// it runs, so it can be read from the bench or the treadmill.
import { useLayoutEffect, useState } from "react";
import { setNativeBarStyle } from "../native";

// How far down iOS draws its clock and battery: beside the camera, and along
// the top when the phone is open upright.
const IOS_COLUMN = 174;
const IOS_BAR = 82;

/** Digits as large as the page allows. A timer, not a live region: whoever runs it says when it starts and ends. */
export function BigClock({ text, ...rest }) {
  return <p className="d-clock" style={{ "--n": text.length }} {...rest}><span>{text}</span></p>;
}

/**
 * Ink as deep as the time left. Only a clock started this moment floods the
 * page. Folding the phone in the middle of one finds the ink where it is.
 */
export function Ink({ level, startedAt }) {
  const [flood] = useState(() => Date.now() - startedAt < 1500);
  return <span className="d-ink" aria-hidden="true" data-flood={flood || undefined} style={{ "--ink-level": level }} />;
}

/**
 * Ink over the top of the strip is ink under iOS's clock and battery, so they
 * turn over with it. On the bench the ink is in the half that stands up, and
 * iOS's bar lies along the top of that. Null when no ink is near either.
 */
export function useBarOnInk(level, bench = false) {
  const tall = bench ? window.innerHeight / 2 : window.innerHeight;
  const covered = level != null && level * tall > tall - (bench ? IOS_BAR : IOS_COLUMN);
  useLayoutEffect(() => {
    if (!covered) return undefined;
    const mode = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    setNativeBarStyle(mode === "dark" ? "light" : "dark");
    return () => { setNativeBarStyle(mode); };
  }, [covered]);
}
