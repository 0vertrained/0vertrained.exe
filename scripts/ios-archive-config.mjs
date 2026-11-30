const liveOrigins = ["https://0vertrained.netlify.app", "https://ios--0vertrained.netlify.app"];
const sandboxOrigin = "https://store-sandbox--0vertrained.netlify.app";
const sandboxProject = "vyjqlneyiyqaqctpfmfe.supabase.co";

export function iosArchiveConfig(distribution, env, capacitor) {
  if (!["billing-off", "store-sandbox", "app-store"].includes(distribution)) {
    throw new Error("OT_IOS_DISTRIBUTION must be billing-off, store-sandbox, or app-store.");
  }
  const sandbox = distribution === "store-sandbox";
  const apiOrigin = env.VITE_IOS_API_ORIGIN || (sandbox ? sandboxOrigin : liveOrigins[0]);
  if (sandbox ? apiOrigin !== sandboxOrigin : !liveOrigins.includes(apiOrigin)) {
    throw new Error("The API origin does not match the selected iOS distribution.");
  }

  const project = new URL(env.VITE_SUPABASE_URL || "about:blank");
  if (project.protocol !== "https:" || project.username || project.password || project.pathname !== "/" || project.search || project.hash) {
    throw new Error("Set VITE_SUPABASE_URL to the Supabase project HTTPS origin.");
  }
  if (sandbox ? project.host !== sandboxProject : project.host === sandboxProject) {
    throw new Error("The Supabase project does not match the selected iOS distribution.");
  }
  const key = env.VITE_SUPABASE_ANON_KEY || "";
  let claims;
  if (key.split(".").length === 3) {
    try { claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url")); } catch { /* Invalid JWT. */ }
  }
  if (!(key.startsWith("sb_publishable_") || claims?.role === "anon") || (sandbox && claims?.ref && project.hostname !== claims.ref + ".supabase.co")) {
    throw new Error("Set the public Supabase publishable or anon key for this project.");
  }
  if (env.VITE_DEMO_MODE === "true") throw new Error("The public iPhone app requires live account mode.");
  if (capacitor.server?.url || capacitor.webDir !== "dist") throw new Error("The public iPhone UI must be packaged locally.");

  const billingEnabled = sandbox || (distribution === "app-store" && env.VITE_PRO_BILLING_ENABLED === "true");
  return {
    apiOrigin, project, billingEnabled,
    capacitor: { ...capacitor,
      // Capacitor origins have separate cookies, IndexedDB and localStorage.
      ...(sandbox ? { server: { ...capacitor.server, hostname: "store-sandbox.localhost" } } : {}),
      plugins: {
        ...capacitor.plugins,
        OTDevice: { ...capacitor.plugins?.OTDevice, distribution, apiOrigin, billingEnabled, supabaseHost: project.host },
        OTSubscriptions: { ...capacitor.plugins?.OTSubscriptions, distribution, billingEnabled },
      },
    },
  };
}
