/**
 * Cloudflare Pages Function: /api/pacing
 *
 * Syncs ES1 / ES2 / ES4 class pacing and all 16 guide prep checklists across
 * devices (classroom Smartboard, home laptop, phone) using Cloudflare Workers KV.
 *
 * Setup in Cloudflare Pages dashboard (free tier):
 *   1. Storage & Databases -> KV -> Create namespace "PACING_KV"
 *   2. Pages project -> Settings -> Bindings -> Add -> KV namespace
 *      Variable name: PACING_KV
 *   3. (Optional) Add environment variable PACING_SECRET to require a custom
 *      sync secret; otherwise the existing teacher-gate token authorizes sync.
 */

const KV_KEY = "teacher-state-v1";
const MAX_BODY_BYTES = 32768;

// Matches teacher/teacher-gate.js default token (VERSION + ":" + HASH)
const DEFAULT_GATE_TOKEN =
  "2:2615ff81363abc6c7b61f88067c4eae311ae05cf5156bb1b4a0f47fb6276ad56";

const VALID_SECTIONS = new Set(["ES1", "ES2", "ES4"]);

const VALID_GUIDES = new Set([
  "unit2-coevolution-guide.html",
  "unit2-origin-universe-guide.html",
  "unit2-asteroid-orbits-guide.html",
  "unit3-earth-interior-guide.html",
  "unit3-plate-boundaries-guide.html",
  "unit3-energy-matter-guide.html",
  "unit4-seasons-guide.html",
  "unit4-earth-sun-dynamics-guide.html",
  "unit4-climate-feedbacks-guide.html",
  "unit4-past-future-guide.html",
  "unit5-wind-guide.html",
  "unit5-water-guide.html",
  "unit5-flooding-guide.html",
  "unit6-fossil-fuels-guide.html",
  "unit6-land-use-guide.html",
  "unit6-mining-guide.html",
  "unit6-field-edition-guide.html",
]);

const VALID_PREP_KEYS = new Set([
  "coevo-prep",
  "origin-prep",
  "asteroid-prep",
  "u3-interior-prep",
  "u3-plates-prep",
  "u3-energy-prep",
  "u4-seasons-prep",
  "u4-earthsun-prep",
  "u4-feedbacks-prep",
  "u4-pastfuture-prep",
  "u5-wind-prep",
  "u5-water-prep",
  "u5-flooding-prep",
  "u6-fossil-prep",
  "u6-landuse-prep",
  "u6-mining-prep",
  "u6-field-prep",
]);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorized(request, env) {
  const token = request.headers.get("X-Teacher-Token") || "";
  if (!token) return false;
  if (env && env.PACING_SECRET) {
    return safeEqual(token, env.PACING_SECRET);
  }
  const expected = (env && env.TEACHER_GATE_TOKEN) || DEFAULT_GATE_TOKEN;
  return safeEqual(token, expected);
}

export function sanitizeState(raw) {
  const out = { version: 1, updatedAt: 0, sections: {}, prep: {} };
  if (!raw || typeof raw !== "object") return out;

  if (raw.sections && typeof raw.sections === "object") {
    for (const secId of VALID_SECTIONS) {
      const rec = raw.sections[secId];
      if (!rec || typeof rec !== "object") continue;
      const ts = Number(rec.updatedAt);
      const updatedAt = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now();
      if (rec.cleared === true || !rec.guide) {
        out.sections[secId] = { cleared: true, updatedAt };
      } else if (VALID_GUIDES.has(rec.guide)) {
        const day = Math.max(1, Math.min(20, Math.floor(Number(rec.day) || 1)));
        const dayTitle =
          typeof rec.dayTitle === "string" ? rec.dayTitle.slice(0, 120) : "";
        out.sections[secId] = { guide: rec.guide, day, dayTitle, updatedAt };
      }
      if (out.sections[secId] && out.sections[secId].updatedAt > out.updatedAt) {
        out.updatedAt = out.sections[secId].updatedAt;
      }
    }
  }

  if (raw.prep && typeof raw.prep === "object") {
    for (const key of Object.keys(raw.prep)) {
      if (!VALID_PREP_KEYS.has(key)) continue;
      const entry = raw.prep[key];
      if (!entry || typeof entry !== "object") continue;
      const ts = Number(entry.updatedAt);
      const updatedAt = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now();
      const rawItems = entry.items && typeof entry.items === "object" ? entry.items : {};
      const items = {};
      for (const id of Object.keys(rawItems)) {
        if (/^p\d{1,2}$/.test(id)) {
          items[id] = Boolean(rawItems[id]);
        }
      }
      out.prep[key] = { items, updatedAt };
      if (updatedAt > out.updatedAt) out.updatedAt = updatedAt;
    }
  }

  return out;
}

/**
 * Per-section and per-prep-checklist last-write-wins merge so two devices
 * updating different sections or different checklists never overwrite each other.
 */
export function mergeStates(existingRaw, incomingRaw) {
  const base = sanitizeState(existingRaw);
  const inc = sanitizeState(incomingRaw);
  const merged = { version: 1, updatedAt: Math.max(base.updatedAt, inc.updatedAt), sections: {}, prep: {} };

  for (const secId of VALID_SECTIONS) {
    const a = base.sections[secId];
    const b = inc.sections[secId];
    if (a && b) {
      merged.sections[secId] = b.updatedAt >= a.updatedAt ? b : a;
    } else if (b) {
      merged.sections[secId] = b;
    } else if (a) {
      merged.sections[secId] = a;
    }
  }

  const allPrep = new Set([...Object.keys(base.prep), ...Object.keys(inc.prep)]);
  for (const key of allPrep) {
    const a = base.prep[key];
    const b = inc.prep[key];
    if (a && b) {
      merged.prep[key] = b.updatedAt >= a.updatedAt ? b : a;
    } else if (b) {
      merged.prep[key] = b;
    } else if (a) {
      merged.prep[key] = a;
    }
  }

  return merged;
}

export async function onRequestGet({ request, env }) {
  if (!env || !env.PACING_KV) {
    return jsonResponse({ ok: false, error: "PACING_KV binding not configured" }, 503);
  }
  if (!isAuthorized(request, env)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }
  const stored = await env.PACING_KV.get(KV_KEY, "json");
  const state = sanitizeState(stored);
  return jsonResponse({ ok: true, state });
}

export async function onRequestPut({ request, env }) {
  if (!env || !env.PACING_KV) {
    return jsonResponse({ ok: false, error: "PACING_KV binding not configured" }, 503);
  }
  if (!isAuthorized(request, env)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "Payload too large" }, 413);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
  }

  const existing = await env.PACING_KV.get(KV_KEY, "json");
  const merged = mergeStates(existing, parsed);
  await env.PACING_KV.put(KV_KEY, JSON.stringify(merged));
  return jsonResponse({ ok: true, state: merged });
}
