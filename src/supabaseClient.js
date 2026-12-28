import { createClient } from "@supabase/supabase-js";
import { loginAddress, loginAddresses } from "./loginDomain";

// These come from environment variables — never hardcode keys in source.
// In Vite, client-exposed vars must be prefixed with VITE_.
// The anon key is safe to expose to the browser BECAUSE Row Level Security
// enforces that a logged-in user can only ever read/write their own rows.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const missingConfig = !supabaseUrl || !supabaseAnonKey;
const demoMode = import.meta.env.VITE_DEMO_MODE === "true";

if (missingConfig && !demoMode) {
  // Visible, early failure so misconfiguration is obvious during setup.
  console.error(
    "Missing Supabase config. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY."
  );
}

const createMockSupabase = () => {
  const chain = {
    select: () => chain, order: () => chain, range: () => Promise.resolve({ data: [], error: null }),
    gte: () => chain, limit: () => chain, single: () => Promise.resolve({ data: null, error: { code: "PGRST116" } }),
    eq: () => chain, update: () => Promise.resolve({ data: null, error: null }),
    upsert: () => Promise.resolve({ data: null, error: null }), delete: () => chain, neq: () => Promise.resolve({ data: null, error: null }),
  };
  return {
    auth: {
      onAuthStateChange: (cb) => { setTimeout(() => cb("INITIAL_SESSION", null), 0); return { data: { subscription: { unsubscribe() {} } } }; },
      getUser: async () => ({ data: { user: null } }),
      getSession: async () => ({ data: { session: null } }),
      signOut: async () => ({ error: null }),
      signInWithPassword: async () => ({ data: null, error: { message: "Demo mode: Supabase disabled" } }),
      signUp: async () => ({ data: null, error: { message: "Demo mode: Supabase disabled" } }),
    },
    from: () => chain,
    rpc: async () => ({ data: [], error: null }),
  };
};

export const supabase = missingConfig ? createMockSupabase() : createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    // No email flows — we use username mapped to a synthetic internal address.
    detectSessionInUrl: false,
  },
});

// Usernames are mapped to an internal address, never one to write to. Which
// domain it has, and how logins move to another, is in src/loginDomain.js.
export function usernameToInternalId(username) {
  return loginAddress(username, import.meta.env?.VITE_AUTH_EMAIL_DOMAIN);
}

// Where an existing login may be found while logins move between domains.
export function internalIdsFor(username) {
  return loginAddresses(username, import.meta.env?.VITE_AUTH_EMAIL_DOMAIN);
}
