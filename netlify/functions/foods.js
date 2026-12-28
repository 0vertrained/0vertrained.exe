// netlify/functions/foods.js
// Food searches and barcode lookups in USDA FoodData Central, for signed-in
// athletes. The browser used to ask USDA itself, with the app's key in its
// code, where anyone could copy it and use up its hourly quota. The key now
// stays here, and USDA sees this server and the search, not the athlete.
//
// Body: { query } for a search or { barcode } for a scanned product. Answers
// { foods } with only the fields src/FoodSearch.jsx reads.
//
// Required env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and
// USDA_API_KEY. VITE_USDA_API_KEY, its name while the browser used it, still
// works; the browser build no longer reads either.
import { hasProfile } from "./_profile.js";

const USDA_SEARCH = "https://api.nal.usda.gov/fdc/v1/foods/search";
const USDA_TIMEOUT_MS = 6_000;
// USDA's ids and older numbers for energy, protein, carbs and fat.
const NUTRIENTS = new Set([1008, 1003, 1005, 1004, "208", "203", "205", "204"]);

const reply = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function searchFor(body) {
  if (typeof body?.barcode === "string") {
    const digits = body.barcode.replace(/\D/g, "");
    return digits.length >= 6 && digits.length <= 14 ? { query: digits, dataType: ["Branded"], pageSize: 5 } : null;
  }
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  return query.length >= 2 && query.length <= 100
    ? { query, dataType: ["Foundation", "SR Legacy", "Survey (FNDDS)", "Branded"], pageSize: 8 } : null;
}

const trimmed = (food) => ({
  description: food?.description,
  lowercaseDescription: food?.lowercaseDescription,
  gtinUpc: food?.gtinUpc,
  servingSize: food?.servingSize,
  servingSizeUnit: food?.servingSizeUnit,
  foodNutrients: (Array.isArray(food?.foodNutrients) ? food.foodNutrients : [])
    .filter((n) => NUTRIENTS.has(n?.nutrientId) || NUTRIENTS.has(n?.nutrientNumber))
    .map(({ nutrientId, nutrientNumber, value }) => ({ nutrientId, nutrientNumber, value })),
});

async function signedInUser(request, url, anon) {
  const bearer = request.headers.get("authorization") || "";
  if (!/^Bearer [^\s]+$/i.test(bearer)) return null;
  const response = await fetch(`${url}/auth/v1/user`, { headers: { authorization: bearer, apikey: anon } });
  return response.ok ? (await response.json())?.id || null : null;
}

export default async function foods(request) {
  if (request.method !== "POST") return reply(405, { error: "Use POST." });
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
  const key = process.env.USDA_API_KEY || process.env.VITE_USDA_API_KEY;
  // 501, not 503: asking again won't help until the key is set.
  if (!url || !anon || !service || !key) return reply(501, { error: "Food search is not set up." });

  try {
    const userId = await signedInUser(request, url, anon);
    if (!userId) return reply(401, { error: "Sign in to search the food database." });
    if (!await hasProfile(url, service, userId)) return reply(403, { error: "Finish creating your account first." });
  } catch {
    return reply(502, { error: "Account check failed." });
  }

  let body;
  try { body = await request.json(); } catch { return reply(400, { error: "Invalid request." }); }
  const search = searchFor(body);
  if (!search) return reply(400, { error: "Search for at least two letters, or a barcode." });

  try {
    const response = await fetch(`${USDA_SEARCH}?${new URLSearchParams({ api_key: key })}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(search),
      signal: AbortSignal.timeout(USDA_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      console.error(`Food search: USDA refused the key (${response.status}).`);
      return reply(501, { error: "Food search is not set up." });
    }
    if (response.status === 429) return reply(429, { error: "The food database is busy." });
    if (!response.ok) return reply(502, { error: "The food database did not answer." });
    const result = await response.json();
    return reply(200, { foods: (Array.isArray(result?.foods) ? result.foods : []).map(trimmed) });
  } catch (error) {
    return reply(error?.name === "TimeoutError" ? 504 : 502, { error: "The food database did not answer." });
  }
}

export const config = { path: "/api/foods" };
