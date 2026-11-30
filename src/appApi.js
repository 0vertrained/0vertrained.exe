// Packaged iOS runs at capacitor://localhost. Keep authenticated app requests
// on the first-party API; external APIs and local app assets use normal fetch.
export const publicApiOrigin = import.meta.env.VITE_IOS_API_ORIGIN || "https://0vertrained.netlify.app";

export function isBundledIOS() {
  return globalThis.location?.protocol === "capacitor:" && window.Capacitor?.isNativePlatform?.() === true;
}

export async function appApiFetch(path, options = {}) {
  if (!isBundledIOS()) return fetch(path, options);
  const url = new URL(path, publicApiOrigin);
  if (!path.startsWith("/api/") || url.origin !== publicApiOrigin || !url.pathname.startsWith("/api/")) {
    throw new Error("Invalid app API route.");
  }
  const http = window.Capacitor.Plugins?.CapacitorHttp;
  if (!http?.request) throw new Error("The app could not open its network connection.");
  const headers = Object.fromEntries(new Headers(options.headers));
  headers["cache-control"] = "no-cache, no-store";
  const result = await http.request({
    url: url.href, method: options.method || "GET", headers,
    ...(options.body != null ? { data: JSON.parse(options.body) } : {}),
    disableRedirects: true,
  });
  const empty = [204, 205, 304].includes(result.status) || result.data == null;
  const body = typeof result.data === "string" ? result.data : JSON.stringify(result.data);
  return new Response(empty ? null : body, { status: result.status, headers: result.headers });
}
