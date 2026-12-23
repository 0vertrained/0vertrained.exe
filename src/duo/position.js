// src/duo/position.js
// How the iPhone Duo is being held. The app is two designs on it, one for the
// phone folded and one for it open, so its screens ask here instead of
// measuring the window themselves.
//
//   folded    the outer screen, upright     466 × 678 points
//   side      the outer screen, on its side 678 × 466
//   opened    the inner screen, wide        951 × 669
//   upright   the inner screen, tall        669 × 951
//
// On every other phone, on an iPad and in a browser the answer is null, and
// the app is laid out as it always was.
//
// In the first three iOS keeps an 84-point strip down one side for the
// camera, the clock and the battery. In the last its bar is back along the
// top. The page reads both as safe-area insets. Nothing else the app runs on
// has an inset on one side only, or a page this wide under a bar that tall,
// so the insets say it is a Duo and the width says how it is held. The height
// is left out of it, because the keyboard shortens the page. The app enlarges
// the page for larger text, up to 1.35 times (AppViewController.swift), which
// makes every length here that much shorter; the limits leave room for it.

import { useSyncExternalStore } from "react";
import { isNativeApp, nativePlugin } from "../native";

const BAR = 50;       // the 84 and 82 point bars, at the largest text size
const FOLDED = 485;   // 390 to 475 wide, its half of a Split View included
const SIDE = 690;     // 502 to 678 wide; opened starts at 704

/** The position for a page's width and safe-area insets, all in CSS pixels. */
export function readPosition({ width = 0, top = 0, right = 0, left = 0 } = {}) {
  if (Math.max(left, right) >= BAR && Math.min(left, right) < 10) {
    return {
      position: width > SIDE ? "opened" : width > FOLDED ? "side" : "folded",
      strip: left > right ? "left" : "right",
    };
  }
  if (top >= BAR && Math.max(left, right) < 10 && width > FOLDED && width <= SIDE) {
    return { position: "upright", strip: "bottom" };
  }
  return null;
}

// position: one of the four above, or null. strip: the edge the app's own
// strip of controls sits on, "right", "left" or "bottom". half: the phone is
// partly folded, so its two halves face different ways.
const NOT_A_DUO = Object.freeze({ position: null, strip: null, half: false });
let current = NOT_A_DUO;
const listeners = new Set();

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Moves the app to a position. The stylesheet reads it from <html>. */
export function holdDuo(change, root = document.documentElement) {
  const next = { ...current, ...change };
  if (next.position === current.position && next.strip === current.strip && next.half === current.half) return;
  current = next.position ? next : { ...NOT_A_DUO, half: next.half };
  if (current.position) {
    root.dataset.duo = current.position;
    root.dataset.strip = current.strip;
  } else {
    delete root.dataset.duo;
    delete root.dataset.strip;
  }
  root.toggleAttribute("data-half", current.half && Boolean(current.position));
  listeners.forEach((listener) => listener());
}

/** { position, strip, half } now, and again whenever the phone is moved. */
export function useDuo() {
  return useSyncExternalStore(subscribe, () => current, () => NOT_A_DUO);
}

/** Open, either way up: there is room for two pages. */
export const isOpen = (position) => position === "opened" || position === "upright";

// Folding and turning the phone resize the page two or three times over, with
// insets that arrive a frame late. A new position waits for that to finish,
// and losing the Duo's insets altogether has to last before it is believed.
const SETTLE_MS = 80;
const GONE_MS = 400;

// Two empty boxes the size of the insets. Turning the phone half way round
// swaps the strip's side and leaves the page's size alone, so there is no
// resize event to go by; the boxes change shape.
function placeProbe(doc) {
  const probe = doc.createElement("div");
  probe.className = "duo-probe";
  probe.setAttribute("aria-hidden", "true");
  const sides = doc.createElement("i");
  const top = doc.createElement("i");
  probe.append(sides, top);
  doc.body.appendChild(probe);
  return {
    boxes: [sides, top],
    read() {
      const side = sides.getBoundingClientRect();
      return { left: side.width, right: side.height, top: top.getBoundingClientRect().width };
    },
  };
}

/** Called once from startNativeShell, so only the iPhone app ever measures. */
export function startDuo({ doc = document, win = window } = {}) {
  if (!isNativeApp()) return;
  const probe = placeProbe(doc);
  const root = doc.documentElement;
  const read = () => readPosition({ width: root.clientWidth, ...probe.read() });
  let timer = 0;
  const moved = () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => holdDuo(read() || NOT_A_DUO, root), read() ? SETTLE_MS : GONE_MS);
  };
  holdDuo(read() || NOT_A_DUO, root);
  win.addEventListener("resize", moved);
  win.addEventListener("orientationchange", moved);
  if (typeof win.ResizeObserver === "function") {
    const observer = new win.ResizeObserver(moved);
    probe.boxes.forEach((box) => observer.observe(box));
  }

  // The page can't tell that the phone is partly folded, so the app says so
  // (DevicePlugin.swift). A build from before it could has no such method.
  const device = nativePlugin("OTDevice");
  if (typeof device?.fold !== "function") return;
  const folded = (state) => holdDuo({ half: state?.half === true }, root);
  try {
    device.addListener?.("fold", folded);
    Promise.resolve(device.fold()).then(folded).catch(() => {});
  } catch { /* the rest of the app doesn't depend on it */ }
}
