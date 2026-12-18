/*
 * Shared Class Section Pacing & Prep Sync Engine (ES1, ES2, ES4)
 * for NYC Earth & Space Science.
 *
 * - Exposes window.ESS_SECTIONS for the Teacher Hub (/teacher) and all 16 day-by-day 5E/3E guides.
 * - Persists instantly in localStorage ("ess-section-pacing-v1" + per-guide "*-prep" keys)
 *   with live cross-tab sync via storage events.
 * - Automatically syncs ES1/ES2/ES4 pacing AND all 16 guide prep checklists across devices
 *   via Cloudflare Pages Function (/api/pacing -> Cloudflare Workers KV "PACING_KV").
 * - Gracefully runs in local-only mode offline or when PACING_KV is not yet bound.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "ess-section-pacing-v1";
  var PREP_META_KEY = "ess-prep-meta-v1";
  var GATE_KEY = "essTeacherGate";
  var CUSTOM_SECRET_KEY = "ess-pacing-secret";
  var API_URL = "/api/pacing";

  var SECTIONS = [
    { id: "ES1", label: "ES1" },
    { id: "ES2", label: "ES2" },
    { id: "ES4", label: "ES4" }
  ];

  // Curriculum order matching teacher/index.html LESSONS
  var GUIDES = [
    { file: "unit2-coevolution-guide.html", unit: 2, short: "Coevolution", title: "Coevolution of Earth & Life", days: 8, prepKey: "coevo-prep" },
    { file: "unit2-origin-universe-guide.html", unit: 2, short: "Origin of the Universe", title: "Origin of the Universe", days: 8, prepKey: "origin-prep" },
    { file: "unit2-asteroid-orbits-guide.html", unit: 2, short: "Asteroid Orbits", title: "Asteroid Orbits", days: 7, prepKey: "asteroid-prep" },
    { file: "unit3-earth-interior-guide.html", unit: 3, short: "Earth's Interior", title: "Earth's Interior", days: 9, prepKey: "u3-interior-prep" },
    { file: "unit3-plate-boundaries-guide.html", unit: 3, short: "Plate Boundaries", title: "Surface Features & Plate Boundaries", days: 9, prepKey: "u3-plates-prep" },
    { file: "unit3-energy-matter-guide.html", unit: 3, short: "Energy & Matter", title: "Energy and Matter", days: 6, prepKey: "u3-energy-prep" },
    { file: "unit4-seasons-guide.html", unit: 4, short: "Seasons", title: "Seasons (3E)", days: 6, prepKey: "u4-seasons-prep" },
    { file: "unit4-earth-sun-dynamics-guide.html", unit: 4, short: "Earth–Sun Dynamics", title: "Earth–Sun Dynamics", days: 8, prepKey: "u4-earthsun-prep" },
    { file: "unit4-climate-feedbacks-guide.html", unit: 4, short: "Climate Feedbacks", title: "Climate Feedbacks", days: 10, prepKey: "u4-feedbacks-prep" },
    { file: "unit4-past-future-guide.html", unit: 4, short: "Past & Future", title: "The Past and the Future", days: 7, prepKey: "u4-pastfuture-prep" },
    { file: "unit5-wind-guide.html", unit: 5, short: "Wind 5E", title: "Wind", days: 11, prepKey: "u5-wind-prep" },
    { file: "unit5-water-guide.html", unit: 5, short: "Water 5E", title: "Water 5E", days: 7, prepKey: "u5-water-prep" },
    { file: "unit5-flooding-guide.html", unit: 5, short: "Flooding 5E", title: "Flooding 5E: Moon Phases & Tides", days: 10, prepKey: "u5-flooding-prep" },
    { file: "unit6-fossil-fuels-guide.html", unit: 6, short: "Fossil Fuels", title: "Burning Fossil Fuels", days: 10, prepKey: "u6-fossil-prep" },
    { file: "unit6-land-use-guide.html", unit: 6, short: "Land Use", title: "Land Use and Biodiversity", days: 8, prepKey: "u6-landuse-prep" },
    { file: "unit6-mining-guide.html", unit: 6, short: "Mining", title: "Mining", days: 9, prepKey: "u6-mining-prep" },
    // Alternate version of all of Unit 6 (not part of the default sequence; "next lesson" never steps into or out of it)
    { file: "unit6-field-edition-guide.html", unit: 6, short: "Field Edition (alt)", title: "Unit 6 Field Edition (alternate)", days: 35, prepKey: "u6-field-prep", alt: true }
  ];

  var GUIDE_BY_FILE = {};
  var PREP_KEYS = [];
  GUIDES.forEach(function (g, idx) {
    g.index = idx;
    GUIDE_BY_FILE[g.file] = g;
    if (g.prepKey) PREP_KEYS.push(g.prepKey);
  });

  var listeners = [];
  var syncStatus = {
    state: "local", // "local" | "syncing" | "synced" | "offline"
    detail: "Saved in this browser",
    lastSyncedAt: 0
  };
  var cloudSupported = null; // null = unknown, true = KV connected, false = 404/503
  var pushTimer = null;
  var pullInFlight = false;
  var lastPullAt = 0;

  function readJson(key) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeJson(key, obj) {
    try {
      localStorage.setItem(key, JSON.stringify(obj));
    } catch (e) {}
  }

  function getAuthToken() {
    try {
      return (
        localStorage.getItem(CUSTOM_SECRET_KEY) ||
        localStorage.getItem(GATE_KEY) ||
        sessionStorage.getItem(GATE_KEY) ||
        ""
      );
    } catch (e) {
      return "";
    }
  }

  function setSyncStatus(state, detail) {
    syncStatus = {
      state: state,
      detail: detail,
      lastSyncedAt: state === "synced" ? Date.now() : syncStatus.lastSyncedAt
    };
    notify();
  }

  function notify() {
    var snap = getAll();
    listeners.forEach(function (fn) {
      try { fn(snap, syncStatus); } catch (e) {}
    });
  }

  function readSectionsRaw() {
    return readJson(STORAGE_KEY);
  }

  function readPrepMeta() {
    return readJson(PREP_META_KEY);
  }

  function getAll() {
    var st = readSectionsRaw();
    var out = {};
    SECTIONS.forEach(function (s) {
      var rec = st[s.id];
      if (rec && !rec.cleared && rec.guide && GUIDE_BY_FILE[rec.guide]) {
        var meta = GUIDE_BY_FILE[rec.guide];
        var day = Math.max(1, Math.min(meta.days, Number(rec.day) || 1));
        out[s.id] = {
          guide: rec.guide,
          day: day,
          dayTitle: typeof rec.dayTitle === "string" ? rec.dayTitle : "",
          updatedAt: rec.updatedAt || 0,
          meta: meta
        };
      } else {
        out[s.id] = null;
      }
    });
    return out;
  }

  function setSection(secId, guideFile, day, dayTitle) {
    var meta = GUIDE_BY_FILE[guideFile];
    if (!meta) return null;
    var clamped = Math.max(1, Math.min(meta.days, Number(day) || 1));
    var st = readSectionsRaw();
    st[secId] = {
      guide: guideFile,
      day: clamped,
      dayTitle: dayTitle || "",
      updatedAt: Date.now()
    };
    writeJson(STORAGE_KEY, st);
    notify();
    schedulePush();
    return getAll()[secId];
  }

  function clearSection(secId) {
    var st = readSectionsRaw();
    st[secId] = { cleared: true, updatedAt: Date.now() };
    writeJson(STORAGE_KEY, st);
    notify();
    schedulePush();
  }

  function nextTarget(rec) {
    if (!rec || !rec.meta) return null;
    if (rec.day < rec.meta.days) {
      return { guide: rec.guide, day: rec.day + 1, meta: rec.meta };
    }
    if (rec.meta.alt) return null;
    var nextGuide = null;
    for (var i = rec.meta.index + 1; i < GUIDES.length; i++) {
      if (!GUIDES[i].alt) { nextGuide = GUIDES[i]; break; }
    }
    if (nextGuide) {
      return { guide: nextGuide.file, day: 1, meta: nextGuide };
    }
    return null;
  }

  function advanceSection(secId, domTitleLookup) {
    var cur = getAll()[secId];
    var nxt = nextTarget(cur);
    if (!nxt) return null;
    var title = "";
    if (typeof domTitleLookup === "function") {
      title = domTitleLookup(nxt.guide, nxt.day) || "";
    }
    return setSection(secId, nxt.guide, nxt.day, title);
  }

  /* =========================================================
     Cloud Sync (/api/pacing <-> Cloudflare KV)
     ========================================================= */
  function buildLocalPayload() {
    var rawSec = readSectionsRaw();
    var sections = {};
    SECTIONS.forEach(function (s) {
      var rec = rawSec[s.id];
      if (!rec || typeof rec !== "object") return;
      var ts = Number(rec.updatedAt) || 1;
      if (rec.cleared) {
        sections[s.id] = { cleared: true, updatedAt: ts };
      } else if (rec.guide && GUIDE_BY_FILE[rec.guide]) {
        sections[s.id] = {
          guide: rec.guide,
          day: Math.max(1, Math.min(GUIDE_BY_FILE[rec.guide].days, Number(rec.day) || 1)),
          dayTitle: typeof rec.dayTitle === "string" ? rec.dayTitle : "",
          updatedAt: ts
        };
      }
    });

    var prepMeta = readPrepMeta();
    var prep = {};
    PREP_KEYS.forEach(function (pk) {
      var items = readJson(pk);
      var hasAnyKey = Object.keys(items).length > 0;
      var ts = Number(prepMeta[pk]) || 0;
      if (hasAnyKey || ts > 0) {
        prep[pk] = { items: items, updatedAt: ts || 1 };
      }
    });

    return { version: 1, sections: sections, prep: prep };
  }

  /**
   * Merge remote KV state into localStorage.
   * Returns { changed: boolean, localAhead: boolean }.
   */
  function applyRemoteState(remote) {
    if (!remote || typeof remote !== "object") return { changed: false, localAhead: false };
    var changed = false;
    var localAhead = false;

    // 1. Merge sections
    var localSec = readSectionsRaw();
    var remoteSec = remote.sections && typeof remote.sections === "object" ? remote.sections : {};
    var secChanged = false;
    SECTIONS.forEach(function (s) {
      var loc = localSec[s.id];
      var rem = remoteSec[s.id];
      var locTs = loc ? (Number(loc.updatedAt) || 1) : 0;
      var remTs = rem ? (Number(rem.updatedAt) || 0) : 0;
      if (rem && remTs > locTs) {
        localSec[s.id] = rem;
        secChanged = true;
      } else if (loc && locTs > remTs) {
        localAhead = true;
      }
    });
    if (secChanged) {
      writeJson(STORAGE_KEY, localSec);
      changed = true;
    }

    // 2. Merge all 16 prep checklists
    var prepMeta = readPrepMeta();
    var remotePrep = remote.prep && typeof remote.prep === "object" ? remote.prep : {};
    var metaChanged = false;
    PREP_KEYS.forEach(function (pk) {
      var locItems = readJson(pk);
      var hasLoc = Object.keys(locItems).length > 0;
      var locTs = Number(prepMeta[pk]) || (hasLoc ? 1 : 0);
      var rem = remotePrep[pk];
      var remTs = rem ? (Number(rem.updatedAt) || 0) : 0;
      if (rem && remTs > locTs) {
        writeJson(pk, rem.items || {});
        prepMeta[pk] = remTs;
        metaChanged = true;
        changed = true;
      } else if (locTs > remTs) {
        localAhead = true;
      }
    });
    if (metaChanged) {
      writeJson(PREP_META_KEY, prepMeta);
    }

    if (changed) notify();
    return { changed: changed, localAhead: localAhead };
  }

  function canUseCloud() {
    if (typeof fetch !== "function") return false;
    if (location.protocol === "file:") return false;
    if (!getAuthToken()) return false;
    return true;
  }

  function pullFromCloud(force) {
    if (!canUseCloud()) return Promise.resolve(false);
    if (cloudSupported === false && !force) return Promise.resolve(false);
    if (pullInFlight) return Promise.resolve(false);
    var now = Date.now();
    if (!force && now - lastPullAt < 5000) return Promise.resolve(false);

    pullInFlight = true;
    lastPullAt = now;
    if (cloudSupported === true || force) {
      setSyncStatus("syncing", "Syncing across devices…");
    }

    return fetch(API_URL, {
      method: "GET",
      headers: { "X-Teacher-Token": getAuthToken() },
      cache: "no-store"
    })
      .then(function (res) {
        if (res.status === 404 || res.status === 503) {
          cloudSupported = false;
          setSyncStatus("local", "Local browser only (bind PACING_KV in Cloudflare Pages to sync across devices)");
          return null;
        }
        if (res.status === 401) {
          cloudSupported = false;
          setSyncStatus("local", "Local only (sync token mismatch)");
          return null;
        }
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.ok) return false;
        cloudSupported = true;
        var res = applyRemoteState(data.state);
        if (res.localAhead) {
          return pushToCloud();
        }
        setSyncStatus("synced", "Synced via Cloudflare KV");
        return true;
      })
      .catch(function () {
        if (cloudSupported === true) {
          setSyncStatus("offline", "Offline — saved locally, will sync when back online");
        }
        return false;
      })
      .finally(function () {
        pullInFlight = false;
      });
  }

  function pushToCloud() {
    if (!canUseCloud() || cloudSupported === false) return Promise.resolve(false);
    setSyncStatus("syncing", "Saving to cloud…");
    var payload = buildLocalPayload();

    return fetch(API_URL, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Teacher-Token": getAuthToken()
      },
      body: JSON.stringify(payload),
      cache: "no-store"
    })
      .then(function (res) {
        if (res.status === 404 || res.status === 503) {
          cloudSupported = false;
          setSyncStatus("local", "Local browser only (bind PACING_KV in Cloudflare Pages to sync across devices)");
          return null;
        }
        if (res.status === 401) {
          cloudSupported = false;
          setSyncStatus("local", "Local only (sync token mismatch)");
          return null;
        }
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.ok) return false;
        cloudSupported = true;
        applyRemoteState(data.state);
        setSyncStatus("synced", "Synced via Cloudflare KV");
        return true;
      })
      .catch(function () {
        if (cloudSupported === true) {
          setSyncStatus("offline", "Offline — saved locally, will sync when back online");
        }
        return false;
      });
  }

  function schedulePush() {
    if (cloudSupported === false) return;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      pushToCloud();
    }, 350);
  }

  function recordPrepChange(prepKey, items) {
    if (!prepKey) return;
    writeJson(prepKey, items || {});
    var meta = readPrepMeta();
    meta[prepKey] = Date.now();
    writeJson(PREP_META_KEY, meta);
    notify();
    schedulePush();
  }

  function subscribe(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }

  window.addEventListener("storage", function (e) {
    if (!e || e.key === STORAGE_KEY || e.key === PREP_META_KEY || PREP_KEYS.indexOf(e.key) !== -1 || e.key === null) {
      notify();
    }
  });

  // Pull fresh state when waking phone / switching back to tab
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && canUseCloud()) {
      pullFromCloud(false);
    }
  });

  // teacher-gate.js dispatches "resize" immediately after password unlock
  window.addEventListener("resize", function () {
    if (cloudSupported === null && lastPullAt === 0 && canUseCloud()) {
      pullFromCloud(false);
    }
  });

  window.addEventListener("online", function () {
    if (canUseCloud()) pullFromCloud(true);
  });

  var API = {
    STORAGE_KEY: STORAGE_KEY,
    SECTIONS: SECTIONS,
    GUIDES: GUIDES,
    GUIDE_BY_FILE: GUIDE_BY_FILE,
    getAll: getAll,
    set: setSection,
    clear: clearSection,
    nextTarget: nextTarget,
    advance: advanceSection,
    recordPrepChange: recordPrepChange,
    getSyncStatus: function () { return syncStatus; },
    syncNow: function () { return pullFromCloud(true); },
    subscribe: subscribe
  };
  window.ESS_SECTIONS = API;

  /* =========================================================
     Auto-mount UI inside day-by-day 5E/3E teaching guides
     ========================================================= */
  function currentGuideFile() {
    var parts = (location.pathname || "").replace(/\/+$/, "").split("/");
    var seg = parts[parts.length - 1] || "";
    if (!seg) return null;
    if (GUIDE_BY_FILE[seg]) return seg;
    if (seg.slice(-5) !== ".html" && GUIDE_BY_FILE[seg + ".html"]) {
      return seg + ".html";
    }
    return null;
  }

  function renderSyncPill(el) {
    if (!el) return;
    el.dataset.status = syncStatus.state;
    var label =
      syncStatus.state === "synced" ? "Synced" :
      syncStatus.state === "syncing" ? "Syncing…" :
      syncStatus.state === "offline" ? "Offline" :
      "Local only";
    el.innerHTML = '<span class="sec-sync-dot" aria-hidden="true"></span><span>' + label + '</span>';
    el.title = syncStatus.detail + " (click to sync now)";
  }

  function mountGuideUI() {
    var file = currentGuideFile();
    var dayViews = Array.prototype.slice.call(document.querySelectorAll('.view[id^="day-"]'));
    if (!file || !dayViews.length) {
      // On Teacher Hub (/teacher) or non-day pages, still trigger initial cloud pull
      pullFromCloud(false);
      return;
    }

    var guideMeta = GUIDE_BY_FILE[file];
    var main = document.querySelector("main.wrap") || document.querySelector("main");
    if (!main) return;

    // Map day number -> day title from DOM <h2>
    var dayTitles = {};
    dayViews.forEach(function (v) {
      var n = Number(v.id.replace("day-", ""));
      var h2 = v.querySelector(".dayhead h2");
      if (n && h2) dayTitles[n] = h2.textContent.trim();
    });

    function lookupTitle(guideFile, dayNum) {
      return guideFile === file ? (dayTitles[dayNum] || "") : "";
    }

    // 1. Create top Class Pacing Bar right inside <main>
    var bar = document.createElement("aside");
    bar.className = "sec-bar";
    bar.setAttribute("aria-label", "Class pacing for ES1, ES2, and ES4");
    bar.innerHTML = '<span class="sec-bar-label">My Classes</span><div class="sec-items"></div><button type="button" class="sec-sync" data-status="local"></button>';
    main.insertBefore(bar, main.firstChild);
    var itemsHost = bar.querySelector(".sec-items");
    var syncPill = bar.querySelector(".sec-sync");
    syncPill.addEventListener("click", function () {
      pullFromCloud(true);
    });

    // 2. Inject one-tap [ES1] [ES2] [ES4] toggles into every day's .dayhead
    var dayControls = [];
    dayViews.forEach(function (v) {
      var n = Number(v.id.replace("day-", ""));
      var head = v.querySelector(".dayhead");
      if (!n || !head) return;
      var ctl = document.createElement("div");
      ctl.className = "sec-day-ctl";
      ctl.dataset.day = String(n);
      ctl.innerHTML = '<span class="sec-day-lbl">Current lesson for:</span>';
      SECTIONS.forEach(function (s) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sec-btn";
        btn.dataset.sec = s.id;
        btn.setAttribute("aria-pressed", "false");
        btn.textContent = s.label;
        btn.title = "Mark Day " + n + " as current lesson for " + s.label;
        btn.addEventListener("click", function () {
          var cur = getAll()[s.id];
          if (cur && cur.guide === file && cur.day === n) {
            clearSection(s.id);
          } else {
            setSection(s.id, file, n, dayTitles[n] || "");
          }
        });
        ctl.appendChild(btn);
      });
      head.appendChild(ctl);
      dayControls.push({ day: n, el: ctl });
    });

    // 3. Prepare badge containers inside top nav Day chips
    var chipMap = {};
    Array.prototype.slice.call(document.querySelectorAll('#chips .chip[href^="#day-"]')).forEach(function (chip) {
      var n = Number((chip.getAttribute("href") || "").replace("#day-", ""));
      if (!n) return;
      var holder = document.createElement("span");
      holder.className = "chip-secs";
      holder.setAttribute("aria-hidden", "true");
      chip.appendChild(holder);
      chipMap[n] = { chip: chip, holder: holder, baseText: "Day " + n };
    });

    // 4. Sync #prep checkboxes with Cloudflare KV (reads full DOM state on change to avoid stale inline closures)
    var prepBoxes = Array.prototype.slice.call(document.querySelectorAll("#prep input[type=checkbox]"));
    function syncPrepDomFromStorage() {
      if (!guideMeta.prepKey || !prepBoxes.length) return;
      var saved = readJson(guideMeta.prepKey);
      prepBoxes.forEach(function (b) {
        var shouldCheck = !!saved[b.id];
        if (b.checked !== shouldCheck) b.checked = shouldCheck;
      });
    }
    if (guideMeta.prepKey && prepBoxes.length) {
      prepBoxes.forEach(function (b) {
        b.addEventListener("change", function () {
          var fresh = {};
          prepBoxes.forEach(function (box) {
            fresh[box.id] = !!box.checked;
          });
          recordPrepChange(guideMeta.prepKey, fresh);
        });
      });
    }

    function activeDayNumber() {
      var h = (location.hash || "").slice(1);
      if (h.indexOf("day-") === 0) return Number(h.replace("day-", "")) || 0;
      return 0;
    }

    function render() {
      var state = getAll();
      var curDay = activeDayNumber();
      renderSyncPill(syncPill);
      syncPrepDomFromStorage();

      // Update top Class Pacing Bar
      itemsHost.innerHTML = "";
      SECTIONS.forEach(function (s) {
        var rec = state[s.id];
        var grp = document.createElement("div");
        grp.className = "sec-pill-group";
        grp.dataset.sec = s.id;

        var a = document.createElement("a");
        a.className = "sec-jump";

        if (rec) {
          var sameGuide = rec.guide === file;
          var isHere = sameGuide && rec.day === curDay;
          if (isHere) grp.classList.add("is-here");
          a.href = sameGuide ? ("#day-" + rec.day) : (rec.guide + "#day-" + rec.day);
          a.title = s.label + " is on " + rec.meta.title + " · Day " + rec.day + (rec.dayTitle ? " (" + rec.dayTitle + ")" : "") + " — click to jump";
          var locText = sameGuide
            ? ("Day " + rec.day + (rec.dayTitle ? " · " + rec.dayTitle : ""))
            : (rec.meta.short + " · Day " + rec.day);
          a.innerHTML = '<span class="sec-tag">' + s.label + '</span><span class="sec-loc"></span>';
          a.querySelector(".sec-loc").textContent = locText;
          grp.appendChild(a);

          var nxt = nextTarget(rec);
          var adv = document.createElement("button");
          adv.type = "button";
          adv.className = "sec-adv";
          adv.textContent = "+1";
          if (nxt) {
            adv.title = "Advance " + s.label + " to " + (nxt.guide === rec.guide ? ("Day " + nxt.day) : (nxt.meta.short + " · Day 1"));
            adv.setAttribute("aria-label", adv.title);
            adv.addEventListener("click", function () {
              advanceSection(s.id, lookupTitle);
            });
          } else {
            adv.disabled = true;
            adv.title = s.label + " is on the final day of the course";
          }
          grp.appendChild(adv);
        } else {
          a.href = curDay ? ("#day-" + curDay) : "#day-1";
          a.title = "Click to jump to Day 1 and mark " + s.label;
          a.innerHTML = '<span class="sec-tag">' + s.label + '</span><span class="sec-loc unset">Not set</span>';
          grp.appendChild(a);
        }
        itemsHost.appendChild(grp);
      });

      // Update per-day toggle buttons
      dayControls.forEach(function (dc) {
        Array.prototype.slice.call(dc.el.querySelectorAll(".sec-btn")).forEach(function (btn) {
          var secId = btn.dataset.sec;
          var rec = state[secId];
          var on = !!(rec && rec.guide === file && rec.day === dc.day);
          btn.setAttribute("aria-pressed", on ? "true" : "false");
          btn.textContent = on ? ("✓ " + secId) : secId;
          btn.title = on
            ? (secId + " is on Day " + dc.day + " (click to unset)")
            : ("Set Day " + dc.day + " as current lesson for " + secId);
        });
      });

      // Update top Day chip badges
      Object.keys(chipMap).forEach(function (k) {
        var dayNum = Number(k);
        var entry = chipMap[dayNum];
        entry.holder.innerHTML = "";
        var activeHere = [];
        SECTIONS.forEach(function (s) {
          var rec = state[s.id];
          if (rec && rec.guide === file && rec.day === dayNum) {
            activeHere.push(s.id);
            var b = document.createElement("span");
            b.className = "chip-sec-badge";
            b.dataset.sec = s.id;
            b.textContent = s.label;
            entry.holder.appendChild(b);
          }
        });
        entry.chip.setAttribute("aria-label", activeHere.length ? (entry.baseText + " (" + activeHere.join(", ") + ")") : entry.baseText);
      });
    }

    subscribe(render);
    window.addEventListener("hashchange", render);
    render();
    pullFromCloud(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountGuideUI);
  } else {
    mountGuideUI();
  }
})();
