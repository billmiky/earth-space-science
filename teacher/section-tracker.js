/*
 * Shared Class Section Pacing Tracker (ES1, ES2, ES4) for NYC Earth & Space Science.
 * - Exposes window.ESS_SECTIONS for the Teacher Hub (/teacher) and all 16 day-by-day 5E/3E guides.
 * - Persists in localStorage ("ess-section-pacing-v1") with live cross-tab sync via storage events.
 * - Auto-mounts inside day-by-day 5E/3E guides: top Class Pacing Bar, Day-chip badges, and
 *   one-tap [ES1] [ES2] [ES4] toggles on every day's header.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "ess-section-pacing-v1";
  var SECTIONS = [
    { id: "ES1", label: "ES1" },
    { id: "ES2", label: "ES2" },
    { id: "ES4", label: "ES4" }
  ];

  // Curriculum order matching teacher/index.html LESSONS
  var GUIDES = [
    { file: "unit2-coevolution-guide.html", unit: 2, short: "Coevolution", title: "Coevolution of Earth & Life", days: 8 },
    { file: "unit2-origin-universe-guide.html", unit: 2, short: "Origin of the Universe", title: "Origin of the Universe", days: 7 },
    { file: "unit2-asteroid-orbits-guide.html", unit: 2, short: "Asteroid Orbits", title: "Asteroid Orbits", days: 7 },
    { file: "unit3-earth-interior-guide.html", unit: 3, short: "Earth's Interior", title: "Earth's Interior", days: 9 },
    { file: "unit3-plate-boundaries-guide.html", unit: 3, short: "Plate Boundaries", title: "Surface Features & Plate Boundaries", days: 9 },
    { file: "unit3-energy-matter-guide.html", unit: 3, short: "Energy & Matter", title: "Energy and Matter", days: 6 },
    { file: "unit4-seasons-guide.html", unit: 4, short: "Seasons", title: "Seasons (3E)", days: 6 },
    { file: "unit4-earth-sun-dynamics-guide.html", unit: 4, short: "Earth–Sun Dynamics", title: "Earth–Sun Dynamics", days: 8 },
    { file: "unit4-climate-feedbacks-guide.html", unit: 4, short: "Climate Feedbacks", title: "Climate Feedbacks", days: 10 },
    { file: "unit4-past-future-guide.html", unit: 4, short: "Past & Future", title: "The Past and the Future", days: 7 },
    { file: "unit5-wind-guide.html", unit: 5, short: "Wind 5E", title: "Wind", days: 11 },
    { file: "unit5-water-guide.html", unit: 5, short: "Water 5E", title: "Water 5E", days: 7 },
    { file: "unit5-flooding-guide.html", unit: 5, short: "Flooding 5E", title: "Flooding 5E: Moon Phases & Tides", days: 10 },
    { file: "unit6-fossil-fuels-guide.html", unit: 6, short: "Fossil Fuels", title: "Burning Fossil Fuels", days: 10 },
    { file: "unit6-land-use-guide.html", unit: 6, short: "Land Use", title: "Land Use and Biodiversity", days: 8 },
    { file: "unit6-mining-guide.html", unit: 6, short: "Mining", title: "Mining", days: 9 }
  ];

  var GUIDE_BY_FILE = {};
  GUIDES.forEach(function (g, idx) {
    g.index = idx;
    GUIDE_BY_FILE[g.file] = g;
  });

  var listeners = [];

  function readState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
    notify();
  }

  function notify() {
    var snap = getAll();
    listeners.forEach(function (fn) {
      try { fn(snap); } catch (e) {}
    });
  }

  function getAll() {
    var st = readState();
    var out = {};
    SECTIONS.forEach(function (s) {
      var rec = st[s.id];
      if (rec && rec.guide && GUIDE_BY_FILE[rec.guide]) {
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
    var st = readState();
    st[secId] = {
      guide: guideFile,
      day: clamped,
      dayTitle: dayTitle || "",
      updatedAt: Date.now()
    };
    writeState(st);
    return getAll()[secId];
  }

  function clearSection(secId) {
    var st = readState();
    delete st[secId];
    writeState(st);
  }

  function nextTarget(rec) {
    if (!rec || !rec.meta) return null;
    if (rec.day < rec.meta.days) {
      return { guide: rec.guide, day: rec.day + 1, meta: rec.meta };
    }
    var nextGuide = GUIDES[rec.meta.index + 1];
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

  function subscribe(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }

  window.addEventListener("storage", function (e) {
    if (!e || e.key === STORAGE_KEY || e.key === null) notify();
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
    subscribe: subscribe
  };
  window.ESS_SECTIONS = API;

  /* =========================================================
     Auto-mount UI inside day-by-day 5E/3E teaching guides
     ========================================================= */
  function currentGuideFile() {
    var path = (location.pathname || "").split("/").pop();
    return GUIDE_BY_FILE[path] ? path : null;
  }

  function mountGuideUI() {
    var file = currentGuideFile();
    var dayViews = Array.prototype.slice.call(document.querySelectorAll('.view[id^="day-"]'));
    if (!file || !dayViews.length) return;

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
    bar.innerHTML = '<span class="sec-bar-label">My Classes</span><div class="sec-items"></div>';
    main.insertBefore(bar, main.firstChild);
    var itemsHost = bar.querySelector(".sec-items");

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

    function activeDayNumber() {
      var h = (location.hash || "").slice(1);
      if (h.indexOf("day-") === 0) return Number(h.replace("day-", "")) || 0;
      return 0;
    }

    function render() {
      var state = getAll();
      var curDay = activeDayNumber();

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
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountGuideUI);
  } else {
    mountGuideUI();
  }
})();
