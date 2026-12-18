/*
 * Shared Inline Guide Editor & Personal "My Notes" Engine
 * for all 16 day-by-day NYC Earth & Space Science 5E/3E teacher guides.
 *
 * - Adds a compact "✎ Edit" toggle to the sticky nav bar so normal teaching stays clean.
 * - In Edit Mode, teachers click any block (schedule steps, goals, Do Nows, conferring
 *   questions, CFUs, answer keys, exit slips, homework, notes, overview cards) to edit
 *   inline with Bold/Italic formatting and 1-click Revert to original.
 * - Adds a personal "My Notes" box to Overview and every Day (always visible & printable
 *   when filled; quiet "+ Add my note" button when empty).
 * - Saves instantly to localStorage and syncs automatically across devices via
 *   Cloudflare Pages Function (/api/guide-edits -> PACING_KV).
 */
(function () {
  "use strict";

  var API_URL = "/api/guide-edits";
  var STORAGE_PREFIX = "ess-guide-edits-v1:";
  var GATE_KEY = "essTeacherGate";
  var CUSTOM_SECRET_KEY = "ess-pacing-secret";

  var VALID_GUIDES = {
    "unit2-coevolution-guide.html": true,
    "unit2-origin-universe-guide.html": true,
    "unit2-asteroid-orbits-guide.html": true,
    "unit3-earth-interior-guide.html": true,
    "unit3-plate-boundaries-guide.html": true,
    "unit3-energy-matter-guide.html": true,
    "unit4-seasons-guide.html": true,
    "unit4-earth-sun-dynamics-guide.html": true,
    "unit4-climate-feedbacks-guide.html": true,
    "unit4-past-future-guide.html": true,
    "unit5-wind-guide.html": true,
    "unit5-water-guide.html": true,
    "unit5-flooding-guide.html": true,
    "unit6-fossil-fuels-guide.html": true,
    "unit6-land-use-guide.html": true,
    "unit6-mining-guide.html": true,
    "unit6-field-edition-guide.html": true
  };

  var BLOCK_SELECTORS = [
    ["goals", ".goals"],
    ["sched", ".sched > li"],
    ["card", ".card"],
    ["confer", ".confer > li"],
    ["cfu", ".cfu"],
    ["qa", ".qa"],
    ["hw", ".hw"],
    ["note", ".note"],
    ["mis", ".mis > div"],
    ["scaf", ".scaf"]
  ];

  var ALLOWED_TAGS = {
    b: true, strong: true, i: true, em: true, u: true, s: true,
    code: true, br: true, p: true, ul: true, ol: true, li: true,
    span: true, div: true, h3: true, h4: true, small: true, a: true,
    sub: true, sup: true, table: true, thead: true, tbody: true,
    tr: true, th: true, td: true
  };

  var DROP_TAGS = {
    script: true, style: true, iframe: true, object: true,
    embed: true, form: true, link: true, meta: true, base: true
  };

  var SAFE_ATTRS = {
    "class": true,
    "title": true,
    "colspan": true,
    "rowspan": true,
    "scope": true,
    "start": true
  };

  function currentGuideFile() {
    var parts = (location.pathname || "").replace(/\/+$/, "").split("/");
    var seg = parts[parts.length - 1] || "";
    if (!seg) return null;
    if (VALID_GUIDES[seg]) return seg;
    if (seg.slice(-5) !== ".html" && VALID_GUIDES[seg + ".html"]) {
      return seg + ".html";
    }
    return null;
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

  function isSafeHref(href) {
    if (!href) return false;
    var trimmed = href.trim();
    if (!trimmed) return false;
    if (trimmed.charAt(0) === "#" || trimmed.charAt(0) === "/") return true;
    var lower = trimmed.toLowerCase();
    if (lower.indexOf("http://") === 0 || lower.indexOf("https://") === 0) return true;
    // Allow relative paths (no scheme before first slash/query/hash)
    if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return true;
    return false;
  }

  function sanitizeNode(node, doc) {
    if (node.nodeType === 3) {
      return doc.createTextNode(node.nodeValue);
    }
    if (node.nodeType !== 1) return null;

    var tag = node.tagName.toLowerCase();
    if (DROP_TAGS[tag]) return null;

    if (!ALLOWED_TAGS[tag]) {
      var frag = doc.createDocumentFragment();
      var child = node.firstChild;
      while (child) {
        var cleanChild = sanitizeNode(child, doc);
        if (cleanChild) frag.appendChild(cleanChild);
        child = child.nextSibling;
      }
      return frag;
    }

    var el = doc.createElement(tag);
    var attrs = node.attributes;
    for (var i = 0; i < attrs.length; i++) {
      var name = attrs[i].name.toLowerCase();
      var val = attrs[i].value;
      if (SAFE_ATTRS[name]) {
        el.setAttribute(name, val);
      } else if (tag === "a" && name === "href") {
        if (isSafeHref(val)) el.setAttribute("href", val.trim());
      } else if (tag === "a" && name === "target" && val === "_blank") {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    }

    var c = node.firstChild;
    while (c) {
      var clean = sanitizeNode(c, doc);
      if (clean) el.appendChild(clean);
      c = c.nextSibling;
    }
    return el;
  }

  function sanitizeHtmlClient(html) {
    if (typeof html !== "string") return "";
    var tpl = document.createElement("template");
    tpl.innerHTML = html;
    var out = document.createElement("div");
    var child = tpl.content.firstChild;
    while (child) {
      var clean = sanitizeNode(child, document);
      if (clean) out.appendChild(clean);
      child = child.nextSibling;
    }
    return out.innerHTML;
  }

  function emptyState(guide) {
    return { version: 1, guide: guide, updatedAt: 0, blocks: {}, notes: {} };
  }

  function normalizeState(guide, raw) {
    var out = emptyState(guide);
    if (!raw || typeof raw !== "object") return out;
    if (raw.blocks && typeof raw.blocks === "object") {
      Object.keys(raw.blocks).forEach(function (id) {
        if (!/^[a-z0-9_-]+:[a-z]+:\d{1,3}$/.test(id)) return;
        var rec = raw.blocks[id];
        if (!rec || typeof rec !== "object") return;
        var ts = Number(rec.updatedAt) || 0;
        if (rec.reverted === true) {
          out.blocks[id] = { reverted: true, updatedAt: ts };
        } else if (typeof rec.html === "string") {
          out.blocks[id] = { html: sanitizeHtmlClient(rec.html), updatedAt: ts };
        }
        if (ts > out.updatedAt) out.updatedAt = ts;
      });
    }
    if (raw.notes && typeof raw.notes === "object") {
      Object.keys(raw.notes).forEach(function (viewId) {
        if (!/^(?:overview|field-trips|day-\d{1,2})$/.test(viewId)) return;
        var rec = raw.notes[viewId];
        if (!rec || typeof rec !== "object") return;
        var ts = Number(rec.updatedAt) || 0;
        var text = typeof rec.text === "string" ? rec.text : "";
        out.notes[viewId] = { text: text, updatedAt: ts };
        if (ts > out.updatedAt) out.updatedAt = ts;
      });
    }
    return out;
  }

  function mergeStates(guide, localRaw, remoteRaw) {
    var a = normalizeState(guide, localRaw);
    var b = normalizeState(guide, remoteRaw);
    var merged = emptyState(guide);
    merged.updatedAt = Math.max(a.updatedAt, b.updatedAt);

    var localNewer = false;
    var remoteChanged = false;

    var blockIds = {};
    Object.keys(a.blocks).forEach(function (k) { blockIds[k] = true; });
    Object.keys(b.blocks).forEach(function (k) { blockIds[k] = true; });
    Object.keys(blockIds).forEach(function (id) {
      var la = a.blocks[id];
      var rb = b.blocks[id];
      if (la && rb) {
        if (rb.updatedAt > la.updatedAt) {
          merged.blocks[id] = rb;
          remoteChanged = true;
        } else {
          merged.blocks[id] = la;
          if (la.updatedAt > rb.updatedAt) localNewer = true;
        }
      } else if (rb) {
        merged.blocks[id] = rb;
        remoteChanged = true;
      } else if (la) {
        merged.blocks[id] = la;
        localNewer = true;
      }
    });

    var noteIds = {};
    Object.keys(a.notes).forEach(function (k) { noteIds[k] = true; });
    Object.keys(b.notes).forEach(function (k) { noteIds[k] = true; });
    Object.keys(noteIds).forEach(function (id) {
      var la = a.notes[id];
      var rb = b.notes[id];
      if (la && rb) {
        if (rb.updatedAt > la.updatedAt) {
          merged.notes[id] = rb;
          remoteChanged = true;
        } else {
          merged.notes[id] = la;
          if (la.updatedAt > rb.updatedAt) localNewer = true;
        }
      } else if (rb) {
        merged.notes[id] = rb;
        remoteChanged = true;
      } else if (la) {
        merged.notes[id] = la;
        localNewer = true;
      }
    });

    return { merged: merged, localNewer: localNewer, remoteChanged: remoteChanged };
  }

  function mount() {
    var file = currentGuideFile();
    var dayViews = Array.prototype.slice.call(document.querySelectorAll('.view[id^="day-"]'));
    if (!file || !dayViews.length) return;

    var storageKey = STORAGE_PREFIX + file;
    var views = Array.prototype.slice.call(document.querySelectorAll(".view[id]")).filter(function (v) {
      return /^(?:overview|field-trips|day-\d{1,2})$/.test(v.id);
    });
    var main = document.querySelector("main.wrap") || document.querySelector("main");
    var chips = document.getElementById("chips");
    if (!main || !chips || !views.length) return;

    var state = loadLocal();
    var blockEls = {};
    var originals = {};
    var noteHosts = {};
    var isEditing = false;
    var activeBlock = null; // { id, el, beforeHtml }
    var activeToolbar = null;
    var openNoteEditors = {}; // viewId -> true while textarea open
    var syncStatus = { state: "local", text: "Saved locally" };
    var cloudSupported = null;
    var pullInFlight = false;
    var lastPullAt = 0;
    var pushInFlight = false;
    var pushQueued = false;
    var hasPulled = false;

    function loadLocal() {
      try {
        var raw = localStorage.getItem(storageKey);
        return normalizeState(file, raw ? JSON.parse(raw) : null);
      } catch (e) {
        return emptyState(file);
      }
    }

    function saveLocal() {
      try {
        localStorage.setItem(storageKey, JSON.stringify(state));
      } catch (e) {}
    }

    // 1. Tag editable blocks deterministically inside each view & capture pristine originals
    views.forEach(function (view) {
      var viewId = view.id;
      BLOCK_SELECTORS.forEach(function (pair) {
        var kind = pair[0];
        var sel = pair[1];
        var nodes = Array.prototype.slice.call(view.querySelectorAll(sel));
        var idx = 0;
        nodes.forEach(function (el) {
          if (el.closest("[data-ge-id]") || el.closest(".ge-note-wrap") || el.closest(".sec-bar")) return;
          var id = viewId + ":" + kind + ":" + idx;
          idx++;
          el.setAttribute("data-ge-id", id);
          blockEls[id] = el;
          originals[id] = el.innerHTML;
        });
      });
    });

    // 2. Inject "✎ Edit" button into #chips .bar-tools
    var barTools = chips.querySelector(".bar-tools");
    if (!barTools) {
      barTools = document.createElement("div");
      barTools.className = "bar-tools";
      chips.appendChild(barTools);
    }
    var editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "ge-topbtn";
    editBtn.id = "ge-toggle";
    editBtn.setAttribute("aria-pressed", "false");
    editBtn.title = "Edit guide text inline and save changes to the server";
    editBtn.textContent = "✎ Edit";
    barTools.insertBefore(editBtn, barTools.firstChild);

    // 3. Inject sticky Edit Mode banner right after .sec-bar (or top of <main>)
    var banner = document.createElement("div");
    banner.className = "ge-banner";
    banner.id = "ge-banner";
    banner.hidden = true;
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Guide editor controls");
    banner.innerHTML =
      '<div class="ge-banner-left">' +
        '<strong>Edit Mode</strong>' +
        '<span class="ge-banner-msg">Click any highlighted block to edit</span>' +
        '<span class="ge-banner-status" id="ge-status"></span>' +
      '</div>' +
      '<button type="button" class="ge-banner-done" id="ge-done">Done</button>';

    var secBar = main.querySelector(".sec-bar");
    if (secBar && secBar.parentNode === main) {
      main.insertBefore(banner, secBar.nextSibling);
    } else {
      main.insertBefore(banner, main.firstChild);
    }
    var bannerMsg = banner.querySelector(".ge-banner-msg");
    var bannerStatus = banner.querySelector(".ge-banner-status");
    var bannerDone = banner.querySelector("#ge-done");

    function countActiveEdits() {
      var count = 0;
      Object.keys(state.blocks).forEach(function (id) {
        var rec = state.blocks[id];
        if (rec && !rec.reverted && typeof rec.html === "string" && blockEls[id]) count++;
      });
      return count;
    }

    function updateStatusUI() {
      var n = countActiveEdits();
      bannerMsg.textContent = n > 0
        ? ("Click any block to edit · " + n + (n === 1 ? " customized block" : " customized blocks"))
        : "Click any highlighted block to edit";
      bannerStatus.textContent = syncStatus.text;

      // Also update subtle sync hint on any visible My Notes card
      Object.keys(noteHosts).forEach(function (vid) {
        var syncEl = noteHosts[vid].querySelector(".ge-note-sync");
        if (syncEl) syncEl.textContent = syncStatus.text;
      });
    }

    function setSyncStatus(st, text) {
      syncStatus = { state: st, text: text };
      updateStatusUI();
    }

    // 4. Apply block state to DOM
    function applyBlocksToDom() {
      Object.keys(blockEls).forEach(function (id) {
        if (activeBlock && activeBlock.id === id) return; // Don't clobber active edit
        var el = blockEls[id];
        var rec = state.blocks[id];
        if (rec && !rec.reverted && typeof rec.html === "string") {
          var safe = sanitizeHtmlClient(rec.html);
          if (el.innerHTML !== safe) el.innerHTML = safe;
          el.classList.add("ge-customized");
        } else {
          if (el.innerHTML !== originals[id]) el.innerHTML = originals[id];
          el.classList.remove("ge-customized");
        }
      });
      updateStatusUI();
    }

    // 5. Personal "My Notes" per view (Overview + each Day)
    function viewLabel(viewId) {
      if (viewId === "overview") return "Overview";
      if (viewId === "field-trips") return "Field trips";
      return "Day " + viewId.replace("day-", "");
    }

    function renderNote(viewId) {
      if (openNoteEditors[viewId]) return;
      var host = noteHosts[viewId];
      if (!host) return;
      var rec = state.notes[viewId];
      var text = rec && typeof rec.text === "string" ? rec.text.trim() : "";
      var label = viewLabel(viewId);
      host.innerHTML = "";

      if (!text) {
        var addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "ge-note-add";
        addBtn.textContent = "+ Add my note for " + label;
        addBtn.addEventListener("click", function () {
          openNoteEditor(viewId);
        });
        host.appendChild(addBtn);
        return;
      }

      var card = document.createElement("div");
      card.className = "ge-note-card";

      var head = document.createElement("div");
      head.className = "ge-note-head";

      var lblWrap = document.createElement("div");
      lblWrap.className = "ge-note-lbl-wrap";
      var lbl = document.createElement("span");
      lbl.className = "ge-note-lbl";
      lbl.textContent = "My Notes · " + label;
      var syncEl = document.createElement("span");
      syncEl.className = "ge-note-sync";
      syncEl.textContent = syncStatus.text;
      lblWrap.appendChild(lbl);
      lblWrap.appendChild(syncEl);

      var actions = document.createElement("div");
      actions.className = "ge-note-actions";
      var editNoteBtn = document.createElement("button");
      editNoteBtn.type = "button";
      editNoteBtn.className = "ge-note-btn";
      editNoteBtn.textContent = "Edit";
      editNoteBtn.addEventListener("click", function () {
        openNoteEditor(viewId);
      });
      actions.appendChild(editNoteBtn);

      head.appendChild(lblWrap);
      head.appendChild(actions);

      var body = document.createElement("p");
      body.className = "ge-note-body";
      body.textContent = rec.text;

      card.appendChild(head);
      card.appendChild(body);
      host.appendChild(card);
    }

    function openNoteEditor(viewId) {
      var host = noteHosts[viewId];
      if (!host) return;
      openNoteEditors[viewId] = true;
      var rec = state.notes[viewId];
      var existing = rec && typeof rec.text === "string" ? rec.text : "";
      var label = viewLabel(viewId);
      host.innerHTML = "";

      var card = document.createElement("div");
      card.className = "ge-note-card";

      var head = document.createElement("div");
      head.className = "ge-note-head";
      var lbl = document.createElement("span");
      lbl.className = "ge-note-lbl";
      lbl.textContent = "My Notes · " + label;
      head.appendChild(lbl);

      var ta = document.createElement("textarea");
      ta.className = "ge-note-ta";
      ta.placeholder = "Add personal reminders, timing adjustments, or ES1 / ES2 / ES4 notes for " + label + "…";
      ta.value = existing;
      ta.setAttribute("aria-label", "My Notes for " + label);

      var foot = document.createElement("div");
      foot.className = "ge-note-foot";

      if (existing.trim()) {
        var delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "ge-note-btn";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", function () {
          delete openNoteEditors[viewId];
          saveNoteValue(viewId, "");
        });
        foot.appendChild(delBtn);
      }

      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ge-note-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", function () {
        delete openNoteEditors[viewId];
        renderNote(viewId);
      });

      var saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "ge-note-btn primary";
      saveBtn.textContent = "Save note";
      saveBtn.addEventListener("click", function () {
        delete openNoteEditors[viewId];
        saveNoteValue(viewId, ta.value);
      });

      ta.addEventListener("keydown", function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          delete openNoteEditors[viewId];
          saveNoteValue(viewId, ta.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          delete openNoteEditors[viewId];
          renderNote(viewId);
        }
      });

      foot.appendChild(cancelBtn);
      foot.appendChild(saveBtn);

      card.appendChild(head);
      card.appendChild(ta);
      card.appendChild(foot);
      host.appendChild(card);
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }

    function saveNoteValue(viewId, rawText) {
      var trimmed = (rawText || "").trim();
      var now = Date.now();
      state.notes[viewId] = { text: trimmed ? rawText.replace(/\s+$/, "") : "", updatedAt: now };
      if (now > state.updatedAt) state.updatedAt = now;
      saveLocal();
      renderNote(viewId);
      updateStatusUI();
      pushToCloud();
    }

    function mountNoteHosts() {
      views.forEach(function (view) {
        var viewId = view.id;
        var host = document.createElement("div");
        host.className = "ge-note-wrap";
        host.dataset.geNote = viewId;

        if (viewId === "overview") {
          var hero = view.querySelector("header.hero");
          if (hero && hero.parentNode === view) {
            view.insertBefore(host, hero.nextSibling);
          } else {
            view.insertBefore(host, view.firstChild);
          }
        } else {
          var goals = view.querySelector(".goals");
          var head = view.querySelector(".dayhead");
          if (goals && goals.parentNode) {
            goals.parentNode.insertBefore(host, goals.nextSibling);
          } else if (head && head.parentNode) {
            head.parentNode.insertBefore(host, head.nextSibling);
          } else {
            view.insertBefore(host, view.firstChild);
          }
        }

        noteHosts[viewId] = host;
        renderNote(viewId);
      });
    }

    function renderAllNotes() {
      views.forEach(function (v) { renderNote(v.id); });
    }

    // 6. Inline Block Editing Lifecycle
    function removeToolbar() {
      if (activeToolbar && activeToolbar.parentNode) {
        activeToolbar.parentNode.removeChild(activeToolbar);
      }
      activeToolbar = null;
    }

    function closeActiveBlock(mode) {
      if (!activeBlock) return;
      var id = activeBlock.id;
      var el = activeBlock.el;
      var beforeHtml = activeBlock.beforeHtml;

      removeToolbar();
      el.removeAttribute("contenteditable");
      el.classList.remove("ge-active");
      activeBlock = null;

      if (mode === "cancel") {
        el.innerHTML = beforeHtml;
        return;
      }

      if (mode === "revert") {
        el.innerHTML = originals[id];
        el.classList.remove("ge-customized");
        var nowRev = Date.now();
        state.blocks[id] = { reverted: true, updatedAt: nowRev };
        if (nowRev > state.updatedAt) state.updatedAt = nowRev;
        saveLocal();
        updateStatusUI();
        pushToCloud();
        return;
      }

      // mode === "save"
      var cleaned = sanitizeHtmlClient(el.innerHTML);
      if (cleaned === beforeHtml) {
        return; // Unchanged — no write needed
      }
      el.innerHTML = cleaned;
      var now = Date.now();
      if (cleaned === originals[id]) {
        el.classList.remove("ge-customized");
        state.blocks[id] = { reverted: true, updatedAt: now };
      } else {
        el.classList.add("ge-customized");
        state.blocks[id] = { html: cleaned, updatedAt: now };
      }
      if (now > state.updatedAt) state.updatedAt = now;
      saveLocal();
      updateStatusUI();
      pushToCloud();
    }

    function openBlock(el) {
      var id = el.getAttribute("data-ge-id");
      if (!id) return;
      if (activeBlock && activeBlock.id === id) return;
      if (activeBlock) closeActiveBlock("save");

      activeBlock = { id: id, el: el, beforeHtml: el.innerHTML };
      el.setAttribute("contenteditable", "true");
      el.classList.add("ge-active");

      var tb = document.createElement("div");
      tb.className = "ge-toolbar";
      tb.setAttribute("role", "toolbar");
      tb.setAttribute("aria-label", "Block formatting and save controls");

      function makeFmtBtn(label, cmd, title) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "ge-tb-btn";
        b.innerHTML = label;
        b.title = title;
        b.addEventListener("mousedown", function (e) {
          e.preventDefault();
          try { document.execCommand(cmd, false, null); } catch (err) {}
        });
        return b;
      }

      tb.appendChild(makeFmtBtn("<b>B</b>", "bold", "Bold (Ctrl+B)"));
      tb.appendChild(makeFmtBtn("<i>I</i>", "italic", "Italic (Ctrl+I)"));

      var saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "ge-tb-btn primary";
      saveBtn.textContent = "Save";
      saveBtn.addEventListener("click", function () {
        closeActiveBlock("save");
      });
      tb.appendChild(saveBtn);

      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ge-tb-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", function () {
        closeActiveBlock("cancel");
      });
      tb.appendChild(cancelBtn);

      var rec = state.blocks[id];
      var isCustom = !!(rec && !rec.reverted && typeof rec.html === "string");
      if (isCustom) {
        var revertBtn = document.createElement("button");
        revertBtn.type = "button";
        revertBtn.className = "ge-tb-btn warn";
        revertBtn.textContent = "Revert to original";
        revertBtn.addEventListener("click", function () {
          closeActiveBlock("revert");
        });
        tb.appendChild(revertBtn);
      }

      var hint = document.createElement("span");
      hint.className = "ge-tb-hint";
      hint.textContent = "Ctrl+Enter saves · Esc cancels";
      tb.appendChild(hint);

      if (el.parentNode) {
        el.parentNode.insertBefore(tb, el.nextSibling);
      }
      activeToolbar = tb;
      el.focus();
    }

    function setEditMode(on) {
      if (!on && activeBlock) {
        closeActiveBlock("save");
      }
      isEditing = !!on;
      document.body.classList.toggle("ge-editing", isEditing);
      editBtn.setAttribute("aria-pressed", isEditing ? "true" : "false");
      editBtn.textContent = isEditing ? "✓ Editing" : "✎ Edit";
      banner.hidden = !isEditing;
      updateStatusUI();
    }

    editBtn.addEventListener("click", function () {
      setEditMode(!isEditing);
    });
    bannerDone.addEventListener("click", function () {
      setEditMode(false);
    });

    // Click delegation for inline blocks in Edit Mode
    main.addEventListener("click", function (e) {
      if (!isEditing) return;
      if (e.target.closest(".ge-toolbar") || e.target.closest(".ge-note-wrap") || e.target.closest(".ge-banner")) {
        return;
      }
      var block = e.target.closest("[data-ge-id]");
      if (!block) return;
      if (e.target.closest("a")) {
        e.preventDefault();
      }
      openBlock(block);
    });

    // Keyboard shortcuts while editing
    document.addEventListener("keydown", function (e) {
      if (!isEditing) return;
      if (activeBlock) {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          closeActiveBlock("save");
        } else if (e.key === "Escape") {
          e.preventDefault();
          closeActiveBlock("cancel");
        }
      } else if (e.key === "Escape" && !document.activeElement.matches("textarea, input")) {
        setEditMode(false);
      }
    });

    window.addEventListener("hashchange", function () {
      if (activeBlock) closeActiveBlock("save");
    });

    // 7. Cloud Sync (Cloudflare Pages Function /api/guide-edits -> PACING_KV)
    function apiEndpoint() {
      return API_URL + "?guide=" + encodeURIComponent(file);
    }

    function pullFromCloud(force) {
      if (pullInFlight) return Promise.resolve();
      if (cloudSupported === false && !force) return Promise.resolve();
      var now = Date.now();
      if (!force && now - lastPullAt < 5000) return Promise.resolve();
      var token = getAuthToken();
      if (!token) return Promise.resolve();

      pullInFlight = true;
      lastPullAt = now;
      if (cloudSupported === true) setSyncStatus("syncing", "Syncing…");

      return fetch(apiEndpoint(), {
        method: "GET",
        cache: "no-store",
        headers: {
          "Accept": "application/json",
          "X-Teacher-Token": token
        }
      })
        .then(function (res) {
          if (res.status === 404 || res.status === 503) {
            cloudSupported = false;
            setSyncStatus("local", "Saved locally");
            return null;
          }
          if (res.status === 401) {
            setSyncStatus("local", "Saved locally");
            return null;
          }
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          if (!data || !data.ok || !data.edits) return;
          cloudSupported = true;
          hasPulled = true;
          var res = mergeStates(file, state, data.edits);
          state = res.merged;
          saveLocal();
          if (res.remoteChanged) {
            applyBlocksToDom();
            renderAllNotes();
          }
          if (res.localNewer) {
            pushToCloud();
          } else {
            setSyncStatus("synced", "Saved to cloud");
          }
        })
        .catch(function () {
          if (cloudSupported === true) {
            setSyncStatus("offline", "Offline — saved locally");
          } else {
            setSyncStatus("local", "Saved locally");
          }
        })
        .finally(function () {
          pullInFlight = false;
        });
    }

    function pushToCloud() {
      if (cloudSupported === false) {
        setSyncStatus("local", "Saved locally");
        return Promise.resolve();
      }
      var token = getAuthToken();
      if (!token) {
        setSyncStatus("local", "Saved locally");
        return Promise.resolve();
      }
      if (pushInFlight) {
        pushQueued = true;
        return Promise.resolve();
      }
      pushInFlight = true;
      setSyncStatus("syncing", "Saving…");

      return fetch(apiEndpoint(), {
        method: "PUT",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "X-Teacher-Token": token
        },
        body: JSON.stringify(state)
      })
        .then(function (res) {
          if (res.status === 404 || res.status === 503) {
            cloudSupported = false;
            setSyncStatus("local", "Saved locally");
            return null;
          }
          if (res.status === 401) {
            setSyncStatus("local", "Saved locally");
            return null;
          }
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          if (!data || !data.ok || !data.edits) return;
          cloudSupported = true;
          hasPulled = true;
          var res = mergeStates(file, state, data.edits);
          state = res.merged;
          saveLocal();
          if (res.remoteChanged) {
            applyBlocksToDom();
            renderAllNotes();
          }
          setSyncStatus("synced", "Saved to cloud");
        })
        .catch(function () {
          setSyncStatus("offline", "Offline — saved locally");
        })
        .finally(function () {
          pushInFlight = false;
          if (pushQueued) {
            pushQueued = false;
            pushToCloud();
          }
        });
    }

    // Live cross-tab sync
    window.addEventListener("storage", function (e) {
      if (e.key === storageKey) {
        state = loadLocal();
        applyBlocksToDom();
        renderAllNotes();
      }
    });

    // Pull on tab focus / reconnect / teacher-gate unlock (teacher-gate dispatches resize)
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") pullFromCloud(false);
    });
    window.addEventListener("online", function () {
      pullFromCloud(true);
    });
    window.addEventListener("resize", function () {
      if (!hasPulled && getAuthToken()) pullFromCloud(false);
    });

    // Initial render + cloud pull
    mountNoteHosts();
    applyBlocksToDom();
    pullFromCloud(false);

    window.ESS_GUIDE_EDITOR = {
      guide: file,
      isEditing: function () { return isEditing; },
      setEditMode: setEditMode,
      getState: function () { return state; },
      pull: function () { return pullFromCloud(true); },
      sanitizeHtml: sanitizeHtmlClient
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
