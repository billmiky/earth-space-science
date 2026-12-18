/**
 * Cloudflare Pages Function: /api/guide-edits
 *
 * Stores and syncs small inline teacher-guide text edits and per-day personal
 * "My Notes" across devices using the existing Cloudflare Workers KV binding
 * `PACING_KV` (one KV key per guide: "guide-edits-v1:<guideFile>").
 */

const KV_PREFIX = "guide-edits-v1:";
const MAX_BODY_BYTES = 131072; // 128 KB per guide
const MAX_BLOCK_HTML = 12000;
const MAX_NOTE_TEXT = 6000;

// Matches teacher/teacher-gate.js default token (VERSION + ":" + HASH)
const DEFAULT_GATE_TOKEN =
  "2:2615ff81363abc6c7b61f88067c4eae311ae05cf5156bb1b4a0f47fb6276ad56";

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

/**
 * Basic server-side HTML sanitization (defense in depth alongside client DOM sanitizer).
 * Strips dangerous tags, inline event handlers, and javascript:/data: URLs.
 */
export function sanitizeHtmlServer(input) {
  if (typeof input !== "string") return "";
  let s = input.slice(0, MAX_BLOCK_HTML);
  s = s.replace(/<\s*(script|iframe|object|embed|style|link|meta|base|form)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");
  s = s.replace(/<\s*(script|iframe|object|embed|style|link|meta|base|form)\b[^>]*\/?>/gi, "");
  s = s.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  s = s.replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data):[\s\S]*?\2/gi, '$1="#"');
  return s;
}

export function sanitizeGuideEdits(guide, raw) {
  const out = { version: 1, guide, updatedAt: 0, blocks: {}, notes: {} };
  if (!raw || typeof raw !== "object") return out;

  if (raw.blocks && typeof raw.blocks === "object") {
    for (const id of Object.keys(raw.blocks)) {
      if (!/^[a-z0-9_-]+:[a-z]+:\d{1,3}$/.test(id)) continue;
      const rec = raw.blocks[id];
      if (!rec || typeof rec !== "object") continue;
      const ts = Number(rec.updatedAt);
      const updatedAt = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now();
      if (rec.reverted === true) {
        out.blocks[id] = { reverted: true, updatedAt };
      } else if (typeof rec.html === "string") {
        out.blocks[id] = { html: sanitizeHtmlServer(rec.html), updatedAt };
      }
      if (out.blocks[id] && out.blocks[id].updatedAt > out.updatedAt) {
        out.updatedAt = out.blocks[id].updatedAt;
      }
    }
  }

  if (raw.notes && typeof raw.notes === "object") {
    for (const viewId of Object.keys(raw.notes)) {
      if (!/^(?:overview|field-trips|day-\d{1,2})$/.test(viewId)) continue;
      const rec = raw.notes[viewId];
      if (!rec || typeof rec !== "object") continue;
      const ts = Number(rec.updatedAt);
      const updatedAt = Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now();
      const text = typeof rec.text === "string" ? rec.text.slice(0, MAX_NOTE_TEXT) : "";
      out.notes[viewId] = { text, updatedAt };
      if (updatedAt > out.updatedAt) out.updatedAt = updatedAt;
    }
  }

  return out;
}

export function mergeGuideEdits(guide, existingRaw, incomingRaw) {
  const base = sanitizeGuideEdits(guide, existingRaw);
  const inc = sanitizeGuideEdits(guide, incomingRaw);
  const merged = {
    version: 1,
    guide,
    updatedAt: Math.max(base.updatedAt, inc.updatedAt),
    blocks: {},
    notes: {},
  };

  const blockIds = new Set([...Object.keys(base.blocks), ...Object.keys(inc.blocks)]);
  for (const id of blockIds) {
    const a = base.blocks[id];
    const b = inc.blocks[id];
    if (a && b) {
      merged.blocks[id] = b.updatedAt >= a.updatedAt ? b : a;
    } else if (b) {
      merged.blocks[id] = b;
    } else if (a) {
      merged.blocks[id] = a;
    }
  }

  const noteIds = new Set([...Object.keys(base.notes), ...Object.keys(inc.notes)]);
  for (const id of noteIds) {
    const a = base.notes[id];
    const b = inc.notes[id];
    if (a && b) {
      merged.notes[id] = b.updatedAt >= a.updatedAt ? b : a;
    } else if (b) {
      merged.notes[id] = b;
    } else if (a) {
      merged.notes[id] = a;
    }
  }

  return merged;
}

function getGuideParam(request) {
  try {
    const url = new URL(request.url);
    const raw = (url.searchParams.get("guide") || "").replace(/\/+$/, "");
    if (VALID_GUIDES.has(raw)) return raw;
    if (!raw.endsWith(".html") && VALID_GUIDES.has(raw + ".html")) return raw + ".html";
    return null;
  } catch {
    return null;
  }
}

export async function onRequestGet({ request, env }) {
  if (!env || !env.PACING_KV) {
    return jsonResponse({ ok: false, error: "PACING_KV binding not configured" }, 503);
  }
  if (!isAuthorized(request, env)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }
  const guide = getGuideParam(request);
  if (!guide) {
    return jsonResponse({ ok: false, error: "Invalid or missing guide parameter" }, 400);
  }
  const stored = await env.PACING_KV.get(KV_PREFIX + guide, "json");
  const edits = sanitizeGuideEdits(guide, stored);
  return jsonResponse({ ok: true, edits });
}

export async function onRequestPut({ request, env }) {
  if (!env || !env.PACING_KV) {
    return jsonResponse({ ok: false, error: "PACING_KV binding not configured" }, 503);
  }
  if (!isAuthorized(request, env)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }
  const guide = getGuideParam(request);
  if (!guide) {
    return jsonResponse({ ok: false, error: "Invalid or missing guide parameter" }, 400);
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

  const existing = await env.PACING_KV.get(KV_PREFIX + guide, "json");
  const merged = mergeGuideEdits(guide, existing, parsed);
  await env.PACING_KV.put(KV_PREFIX + guide, JSON.stringify(merged));
  return jsonResponse({ ok: true, edits: merged });
}
