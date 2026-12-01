// src/tabLink.js
// A link into the app can name a screen: /?tab=Recovery opens the detail
// behind the call (the Edition notifications use it), /?tab=Train a tab. The
// app reads it at launch and when a tapped notification brings an open
// window forward (src/pwa.js), then takes it out of the address.
import { TABS_ORDER } from "./AppBottomNav";

const LINKABLE = [...TABS_ORDER, "Recovery"];

// The screen a same-origin link names, or null.
export function linkedTab(href, origin = window.location.origin) {
  try {
    const url = new URL(href, origin);
    if (url.origin !== origin) return null;
    const name = (url.searchParams.get("tab") || "").toLowerCase();
    return LINKABLE.find((tab) => tab.toLowerCase() === name) || null;
  } catch {
    return null;
  }
}

// The same address without its tab, for history.replaceState.
export function withoutTabLink(href, origin = window.location.origin) {
  try {
    const url = new URL(href, origin);
    if (!url.searchParams.has("tab")) return null;
    url.searchParams.delete("tab");
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}
