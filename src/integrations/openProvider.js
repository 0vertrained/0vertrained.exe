import { isBundledIOS } from "../appApi";

// Web and the personal build already return to their HTTPS origin. The public
// binary authorizes in a system browser session and keeps its UI on-device.
export async function openProvider(url, provider) {
  if (!isBundledIOS()) {
    window.location.href = url;
    return;
  }
  const { search } = await window.Capacitor.Plugins.OTDevice.authorizeProvider({ url, provider });
  const params = new URLSearchParams(search);
  const success = provider === "oura" ? params.get("oura_connected") === "true" : params.get(provider) === "connected";
  if (!success && !params.has(provider + "_error")) throw new Error("Could not confirm the connection.");
  window.location.assign("/?" + params.toString() + "#/settings");
}
