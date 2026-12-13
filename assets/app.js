/* Blackshaw Head Community Map
   Plain JavaScript + Leaflet. No build step: edit and push.
   Data: listed buildings from data/listed-buildings.json, approved neighbour
   houses from the Google Apps Script feed (see apps-script/Code.gs). */
(function () {
  "use strict";

  const CFG = Object.assign({
    appsScriptUrl: "",
    boundaryFile: "data/parish-boundary.geojson",
    boundaryFallbackUrl: "https://mapit.mysociety.org/area/59191.geojson",
    centre: [53.7465, -2.065],
    zoom: 14,
    contactEmail: ""
  }, window.MAP_CONFIG || {});

  const LANE_NAMES = [
    "Badger Lane", "Davey Lane", "Davey Lane Top", "Dark Lane", "Greenland Road", "High Street, Colden",
    "Jack Bridge, Colden", "Jumble Hole Road", "Land Lane", "Long Causeway", "Lower Lane", "Marsh Lane",
    "Moor Lane", "Moorcock Road", "New Road", "New Shaw Lane", "Old Shaw Lane", "Underbank", "Underbank Avenue"
  ];
  const LABEL_ZOOM = 16;        // house names appear from this zoom level
  const CACHE_KEY = "bhcm-approved-v1";

  /* ---------- state ---------- */
  let listed = [], approved = [];
  let selId = null, query = "", mode = "browse";
  let addDraft = blankDraft(), addMsg = null, sending = false, addStartedAt = 0;
  const markers = new Map();   // id -> {marker, place}
  const all = () => listed.concat(approved);
  function blankDraft() { return { name: "", lane: "", note: "", email: "", consent: false, website: "" }; }

  /* ---------- map ---------- */
  const map = L.map("map", {
    zoomControl: false, zoomSnap: 0.5, zoomDelta: 1, wheelPxPerZoomLevel: 90,
    minZoom: 12, maxZoom: 19, tap: true, preferCanvas: false
  }).setView(CFG.centre, CFG.zoom);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, maxNativeZoom: 19, detectRetina: false,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · Listed buildings &copy; <a href="https://historicengland.org.uk/listing/the-list/" target="_blank" rel="noopener">Historic England</a>'
  }).addTo(map);
  map.attributionControl.setPrefix(false);
  map.setMaxBounds(L.latLngBounds([53.715, -2.13], [53.78, -2.0]).pad(0.2));

  const mapEl = document.getElementById("map");
  function zoomClass() { mapEl.classList.toggle("map-far", map.getZoom() < LABEL_ZOOM); }
  map.on("zoomend", zoomClass); zoomClass();

  /* parish boundary: local copy first, then MapIt */
  (async function loadBoundary() {
    const sources = [CFG.boundaryFile, CFG.boundaryFallbackUrl].filter(Boolean);
    for (const url of sources) {
      try {
        const r = await fetch(url, { cache: "force-cache" });
        if (!r.ok) continue;
        const gj = await r.json();
        const layer = L.geoJSON(gj, { style: () => ({ className: "boundary", interactive: false }) }).addTo(map);
        layer.bringToBack();
        if (!location.hash.startsWith("#h/")) map.fitBounds(layer.getBounds(), { padding: [20, 20] });
        map.setMaxBounds(layer.getBounds().pad(0.6));
        return;
      } catch (_) { /* try next source */ }
    }
  })();

  /* ---------- markers ---------- */
  const GLYPH = {
    house: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 11.2 12 4.6l7.5 6.6V19.5h-5v-5h-5v5h-5z"/></svg>',
    landmark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 19 12l-7 8.5L5 12z"/></svg>'
  };
  const kindOf = p => p.src === "added" ? "added" : p.kind === "landmark" ? "landmark" : "listed";
  function iconFor(p, sel) {
    const kind = kindOf(p), size = sel ? 40 : 30;
    return L.divIcon({
      className: "pin " + kind + (sel ? " sel" : ""), html: "<span>" + (kind === "landmark" ? GLYPH.landmark : GLYPH.house) + "</span>",
      iconSize: [size, size], iconAnchor: [size / 2, size / 2]
    });
  }
  function addMarker(p) {
    const m = L.marker([p.lat, p.lng], { icon: iconFor(p, false), title: p.name, alt: p.name, keyboard: true, riseOnHover: true })
      .bindTooltip(p.name, { permanent: true, direction: "right", offset: [14, 0], className: "lbl", interactive: false })
      .on("click", () => select(p.id, false))
      .addTo(map);
    markers.set(p.id, { marker: m, place: p });
  }
  function syncMarkers() {
    const want = new Map(all().map(p => [p.id, p]));
    for (const [id, o] of markers) if (!want.has(id)) { o.marker.remove(); markers.delete(id); }
    for (const p of want.values()) if (!markers.has(p.id)) addMarker(p);
    refreshSelection();
    scheduleDeclutter();
  }
  let lastSel = null;
  function refreshSelection() {
    for (const id of [lastSel, selId]) {
      const o = id && markers.get(id); if (!o) continue;
      const sel = id === selId;
      o.marker.setIcon(iconFor(o.place, sel));
      o.marker.setZIndexOffset(sel ? 1000 : 0);
      const t = o.marker.getTooltip(); const el = t && t.getElement();
      if (el) el.classList.toggle("sel", sel);
    }
    lastSel = selId;
  }

  /* hide labels that would overlap, keeping the selected one and the shortest names first */
  let declutterT = 0;
  function scheduleDeclutter() { clearTimeout(declutterT); declutterT = setTimeout(declutter, 60); }
  function declutter() {
    if (map.getZoom() < LABEL_ZOOM) return;
    const items = [];
    for (const [id, o] of markers) {
      const t = o.marker.getTooltip(); const el = t && t.getElement(); if (!el) continue;
      const pt = map.latLngToContainerPoint(o.marker.getLatLng());
      items.push({ id, el, pt, w: o.place.name.length * 7.1 + 22, p: o.place });
    }
    items.sort((a, b) => (b.id === selId) - (a.id === selId) || (b.p.src === "added") - (a.p.src === "added") || a.p.name.length - b.p.name.length);
    const boxes = items.map(i => ({ x: i.pt.x - 16, y: i.pt.y - 16, w: 32, h: 32 }));
    for (const i of items) {
      const b = { x: i.pt.x + 16, y: i.pt.y - 13, w: i.w, h: 26 };
      const hit = boxes.some(o => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
      const show = i.id === selId || !hit;
      i.el.style.visibility = show ? "" : "hidden";
      if (show) boxes.push(b);
    }
  }
  map.on("zoomend moveend", scheduleDeclutter);

  /* ---------- data ---------- */
  async function loadListed() {
    try {
      const r = await fetch("data/listed-buildings.json");
      const j = await r.json();
      listed = (j.places || []).map(p => Object.assign({}, p, { src: "listed" }));
    } catch (_) { listed = []; toast("Couldn't load the listed buildings. Try refreshing."); }
  }
  function cleanApproved(arr) {
    return (Array.isArray(arr) ? arr : []).map(h => {
      const lat = +h.lat, lng = +h.lng;
      if (!isFinite(lat) || !isFinite(lng) || typeof h.name !== "string" || !h.id) return null;
      return {
        id: "s-" + String(h.id).replace(/[^\w-]/g, ""), name: h.name.slice(0, 80), lat, lng,
        lane: typeof h.lane === "string" ? h.lane.slice(0, 60) : "", note: typeof h.note === "string" ? h.note.slice(0, 200) : "",
        kind: "house", src: "added"
      };
    }).filter(Boolean);
  }
  async function loadApproved() {
    try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); if (c) approved = cleanApproved(c); } catch (_) {}
    if (!CFG.appsScriptUrl) return;
    try {
      const r = await fetch(CFG.appsScriptUrl + "?action=houses&t=" + Math.floor(Date.now() / 60000));
      const j = await r.json();
      if (j && j.ok) {
        approved = cleanApproved(j.houses);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(j.houses)); } catch (_) {}
      }
    } catch (_) { /* keep cached copy */ }
  }

  /* ---------- panel ---------- */
  const sheet = document.getElementById("sheet");
  const appEl = document.getElementById("app");
  const h = (t, props, ...kids) => {
    const e = document.createElement(t);
    if (props) for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    kids.flat().forEach(c => { if (c == null || c === false) return; e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  };
  function swatch(p) {
    const k = kindOf(p), i = document.createElement("i");
    i.className = "pin-mini " + k; i.setAttribute("aria-hidden", "true");
    i.innerHTML = k === "landmark" ? GLYPH.landmark : GLYPH.house;
    return i;
  }
  function matches() {
    const q = query.trim().toLowerCase(); if (!q) return [];
    const words = q.split(/\s+/);
    return all().filter(p => { const s = (p.name + " " + (p.lane || "")).toLowerCase(); return words.every(w => s.includes(w)); })
      .sort((a, b) => a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q) || a.name.localeCompare(b.name)).slice(0, 40);
  }
  function list(items) {
    return h("ul", { class: "results" }, items.map(p => h("li", {},
      h("button", { type: "button", onclick: () => select(p.id, true) }, swatch(p), h("span", { class: "nm" }, p.name), h("span", { class: "ln" }, p.lane || "")))));
  }
  function about() {
    return h("div", { class: "about" },
      h("p", {}, "White pins are Historic England listed buildings. Green pins are houses neighbours have added, each checked by a volunteer before it appears. Gold pins are inns and landmarks."),
      h("p", {}, "House names only. We never show who lives anywhere. ", h("a", { href: "privacy.html" }, "Privacy notice"), "."),
      CFG.contactEmail ? h("p", {}, "To correct or remove a house, email " + CFG.contactEmail + ".") : null);
  }

  /* phone helpers: search results drop down under the search box, and a floating
     button takes people from the map to the details below it */
  const isWide = () => window.matchMedia("(min-width:900px)").matches;
  const drop = document.getElementById("drop");
  const nextBtn = document.getElementById("toForm");
  let sheetInView = false;
  function renderDrop() {
    const q = query.trim();
    drop.textContent = "";
    if (!q || mode !== "browse" || selId || isWide()) { drop.hidden = true; return; }
    const res = matches();
    if (res.length) drop.append(h("p", { class: "eyebrow" }, res.length + (res.length === 1 ? " match" : " matches")), list(res));
    else drop.append(
      h("p", { class: "eyebrow" }, "No matches"),
      h("p", { class: "empty" }, "“" + q + "” isn't on the map yet. If it's your house, add it so the next driver can find it."),
      h("div", { class: "actions", style: "margin-bottom:8px" }, h("button", { class: "btn primary", type: "button", onclick: () => startAdd(q) }, "Add “" + q + "”")));
    drop.hidden = false;
  }
  function updateNext() {
    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
    const show = !isWide() && !sheetInView && !atBottom && (mode === "add" || !!selId);
    nextBtn.hidden = !show;
    nextBtn.textContent = mode === "add" ? "Next: add the details ↓" : "See details and directions ↓";
  }
  nextBtn.onclick = () => {
    sheet.scrollIntoView({ behavior: "smooth", block: "start" });
    if (mode === "add") setTimeout(() => { const el = document.getElementById("f-name"); if (el && !el.value) try { el.focus({ preventScroll: true }); } catch (_) {} }, 450);
  };
  window.addEventListener("scroll", () => { if (!nextBtn.hidden || mode === "add" || selId) updateNext(); }, { passive: true });
  if (window.IntersectionObserver) new IntersectionObserver(es => { sheetInView = es[0].isIntersecting; updateNext(); }, { rootMargin: "0px 0px -45% 0px" }).observe(sheet);

  function renderSheet() {
    renderDrop();
    sheet.textContent = "";
    appEl.classList.toggle("has-sel", !!selId);
    appEl.classList.toggle("adding", mode === "add");
    document.getElementById("addBtn").textContent = mode === "add" ? "Cancel" : "Add your house";
    updateNext();
    if (typeof showFind === "function") showFind();
    if (mode === "add") { sheet.appendChild(addForm()); return; }
    const sel = all().find(p => p.id === selId);
    if (sel) { sheet.appendChild(placeCard(sel)); return; }
    const res = matches();
    if (query.trim()) {
      sheet.appendChild(h("p", { class: "eyebrow" }, res.length ? res.length + (res.length === 1 ? " match" : " matches") : "No matches"));
      if (!res.length) {
        sheet.appendChild(h("p", { class: "empty" }, "“" + query.trim() + "” isn't on the map yet. If it's your house, add it so the next driver can find it."));
        sheet.appendChild(h("div", { class: "actions", style: "margin-top:10px" },
          h("button", { class: "btn primary", type: "button", onclick: () => startAdd(query.trim()) }, "Add “" + query.trim() + "”")));
      } else sheet.appendChild(list(res));
      return;
    }
    sheet.appendChild(h("h2", { class: "count" }, all().length + " houses on the map"));
    sheet.appendChild(h("p", { class: "empty", style: "margin-bottom:10px" }, "Search by house name, or tap a pin on the map. If your house isn't here yet, add it."));
    sheet.appendChild(list(all().slice().sort((a, b) => a.name.localeCompare(b.name))));
    sheet.appendChild(about());
  }

  function placeLink(p) { return location.origin + location.pathname + "#h/" + p.id; }
  function placeCard(p) {
    const lat = p.lat.toFixed(5), lng = p.lng.toFixed(5);
    return h("div", { class: "place" },
      h("p", { class: "eyebrow" }, p.src === "added" ? "Added by a neighbour" : p.kind === "landmark" ? "Listed landmark" : "Listed building"),
      h("h2", {}, p.name),
      p.lane ? h("p", { class: "meta" }, p.lane) : null,
      p.note ? h("p", { class: "note" }, p.note) : null,
      me ? h("p", { class: "dist", id: "dist", role: "status" }, h("i", { class: "me-icon", "aria-hidden": "true" }), distText(p)) : null,
      h("dl", { class: "facts" }, h("dt", {}, "Lat, long"), h("dd", {}, lat + ", " + lng)),
      h("div", { class: "actions" },
        h("a", { class: "btn primary", href: "https://www.google.com/maps/dir/?api=1&destination=" + lat + "," + lng, target: "_blank", rel: "noopener" }, "Directions"),
        me ? null : h("button", { class: "btn ghost", type: "button", onclick: () => { if (!isWide()) window.scrollTo({ top: 0, behavior: "smooth" }); startLocate(); } }, "Show where I am"),
        h("button", { class: "btn ghost", type: "button", onclick: () => copy(placeLink(p), "Link copied. Send it to a courier or add it to delivery notes.") }, "Copy link to this house"),
        h("button", { class: "btn ghost", type: "button", onclick: () => select(null) }, "Back to list")));
  }

  function addForm() {
    const f = h("form", { novalidate: true });
    const field = (id, el) => { el.id = id; return el; };
    const nameIn = field("f-name", h("input", { maxlength: "80", placeholder: "e.g. Rose Cottage", autocomplete: "off" }));
    nameIn.value = addDraft.name; nameIn.oninput = () => addDraft.name = nameIn.value;
    const laneSel = field("f-lane", h("select", {}, h("option", { value: "" }, "Not sure"), h("option", { value: "Private track" }, "Private track"), LANE_NAMES.map(n => h("option", { value: n }, n))));
    laneSel.value = addDraft.lane; laneSel.onchange = () => addDraft.lane = laneSel.value;
    const noteIn = field("f-note", h("textarea", { maxlength: "200", placeholder: "e.g. Green gate, second house past the chapel" }));
    noteIn.value = addDraft.note; noteIn.oninput = () => addDraft.note = noteIn.value;
    const emailIn = field("f-email", h("input", { type: "email", maxlength: "120", autocomplete: "email", inputmode: "email", placeholder: "you@example.com" }));
    emailIn.value = addDraft.email; emailIn.oninput = () => addDraft.email = emailIn.value;
    const consentIn = field("f-consent", h("input", { type: "checkbox" }));
    consentIn.checked = addDraft.consent; consentIn.onchange = () => addDraft.consent = consentIn.checked;
    const hpIn = field("f-website", h("input", { tabindex: "-1", autocomplete: "off" }));
    hpIn.value = addDraft.website; hpIn.oninput = () => addDraft.website = hpIn.value;
    const off = !CFG.appsScriptUrl;

    f.append(
      h("p", { class: "eyebrow" }, "Add your house"),
      h("p", { class: "empty" }, "Drag the map until the red cross is on your house, then fill this in. A local volunteer checks each house before it appears, and we'll email you when it's on the map."),
      h("label", { for: "f-name" }, "House name", nameIn),
      h("label", { for: "f-lane" }, "Lane ", h("small", {}, "(optional)"), laneSel),
      h("label", { for: "f-note" }, "How to spot it ", h("small", {}, "(optional)"), noteIn),
      h("label", { for: "f-email" }, "Your email ", h("small", {}, "(only used to tell you it's approved, never shown)"), emailIn),
      h("label", { class: "check", for: "f-consent" }, consentIn, h("span", {}, "I live here or have the owner's permission, and I'm happy to be emailed about this entry. ", h("a", { href: "privacy.html", target: "_blank" }, "Privacy notice"))),
      h("label", { class: "hp", for: "f-website", "aria-hidden": "true" }, "Leave this empty", hpIn),
      addMsg ? h("p", { class: "msg " + addMsg.type, role: addMsg.type === "err" ? "alert" : "status" }, addMsg.text) : null,
      off ? h("p", { class: "msg" }, "Adding houses isn't switched on yet. The map's organiser needs to connect the approval sheet.") : null,
      h("div", { class: "actions" },
        h("button", { class: "btn primary", type: "submit", disabled: off || sending }, sending ? "Sending…" : "Send for approval"),
        h("button", { class: "btn ghost", type: "button", onclick: cancelAdd }, "Cancel")));
    f.addEventListener("submit", e => { e.preventDefault(); submitHouse(); });
    if (isWide()) setTimeout(() => { try { (addDraft.name ? emailIn : nameIn).focus({ preventScroll: true }); } catch (_) {} }, 0);
    return f;
  }

  /* ---------- actions ---------- */
  function select(id, fly) {
    selId = id; mode = "browse";
    document.getElementById("cross").hidden = true; document.getElementById("addhint").hidden = true;
    const o = id && markers.get(id);
    if (o && fly) map.flyTo(o.marker.getLatLng(), Math.max(map.getZoom(), 17), { duration: .6 });
    if (fly && !isWide()) { try { document.getElementById("q").blur(); } catch (_) {} window.scrollTo({ top: 0, behavior: "smooth" }); }
    try { history.replaceState(null, "", id ? "#h/" + id : location.pathname + location.search); } catch (_) {}
    refreshSelection(); scheduleDeclutter(); renderSheet(); showFind();
  }
  function startAdd(prefill) {
    mode = "add"; selId = null; refreshSelection(); addMsg = null;
    addDraft = Object.assign(blankDraft(), { name: prefill || "" });
    addStartedAt = Date.now();
    document.getElementById("cross").hidden = false; document.getElementById("addhint").hidden = false;
    if (map.getZoom() < 16) map.flyTo(map.getCenter(), 16, { duration: .5 });
    if (!isWide()) { try { document.getElementById("q").blur(); } catch (_) {} window.scrollTo({ top: 0, behavior: "smooth" }); }
    renderSheet();
  }
  function cancelAdd() {
    mode = "browse"; addMsg = null;
    document.getElementById("cross").hidden = true; document.getElementById("addhint").hidden = true;
    renderSheet();
  }
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  async function submitHouse() {
    const name = addDraft.name.trim().replace(/\s+/g, " ");
    const email = addDraft.email.trim();
    if (!name) { addMsg = { type: "err", text: "Enter the house name." }; return renderSheet(); }
    if (!EMAIL_RE.test(email)) { addMsg = { type: "err", text: "Enter an email address so we can tell you when it's approved." }; return renderSheet(); }
    if (!addDraft.consent) { addMsg = { type: "err", text: "Tick the box to confirm you live here or have the owner's permission." }; return renderSheet(); }
    const c = map.getCenter();
    const body = {
      action: "submit", name: name.slice(0, 80), lane: addDraft.lane, note: addDraft.note.trim().slice(0, 200),
      lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6), email: email.slice(0, 120), consent: true,
      website: addDraft.website, elapsedMs: Date.now() - addStartedAt
    };
    sending = true; addMsg = null; renderSheet();
    try {
      // text/plain avoids a CORS preflight, which Apps Script can't answer
      const r = await fetch(CFG.appsScriptUrl, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "text/plain;charset=utf-8" } });
      const j = await r.json();
      sending = false;
      if (j && j.ok) {
        mode = "browse";
        document.getElementById("cross").hidden = true; document.getElementById("addhint").hidden = true;
        renderSheet();
        sheet.prepend(h("p", { class: "msg ok", role: "status", style: "margin-bottom:10px" },
          "Thanks. " + name + " has been sent for approval. We'll email you when it's on the map."));
        if (!isWide()) sheet.scrollIntoView({ behavior: "smooth", block: "start" });
        addDraft = blankDraft();
      } else {
        addMsg = { type: "err", text: (j && j.error) || "That didn't go through. Check the details and try again." };
        renderSheet();
      }
    } catch (_) {
      sending = false;
      addMsg = { type: "err", text: "Couldn't send just now. Check your connection and try again." };
      renderSheet();
    }
  }
  function copy(text, done) {
    const ok = () => toast(done || "Copied");
    const fallback = () => { const t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand("copy"); ok(); } catch (_) { toast(text); } t.remove(); };
    try { navigator.clipboard.writeText(text).then(ok, fallback); } catch (_) { fallback(); }
  }
  let toastT = 0;
  function toast(m) { const t = document.getElementById("toast"); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }

  /* ---------- where am I? ----------
     The visitor's position is only used in their browser to draw the dot and work
     out the distance. It is never sent anywhere or stored. */
  const locBtn = document.getElementById("locate"), findBtn = document.getElementById("findme");
  let me = null, meDot = null, meAcc = null, watchId = null, fitOnFix = false, wantWatch = false;
  const meIcon = L.divIcon({ className: "me-pin", html: "<span></span>", iconSize: [24, 24], iconAnchor: [12, 12] });
  function metres(a, b) {
    const R = 6371000, t = x => x * Math.PI / 180;
    const dLat = t(b[0] - a[0]), dLng = t(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(t(a[0])) * Math.cos(t(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  function compass(a, b) {
    const t = x => x * Math.PI / 180;
    const y = Math.sin(t(b[1] - a[1])) * Math.cos(t(b[0]));
    const x = Math.cos(t(a[0])) * Math.sin(t(b[0])) - Math.sin(t(a[0])) * Math.cos(t(b[0])) * Math.cos(t(b[1] - a[1]));
    const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8];
  }
  function distText(p) {
    if (!me) return "";
    const d = metres(me.ll, [p.lat, p.lng]);
    if (d < 40) return "You're here, or very close.";
    const far = d < 1000 ? Math.round(d / 10) * 10 + " m" : (d / 1000).toFixed(d < 10000 ? 1 : 0) + " km";
    return p.name + " is about " + far + " to the " + compass(me.ll, [p.lat, p.lng]) + " of you.";
  }
  function updateDist() {
    const el = document.getElementById("dist"), p = all().find(x => x.id === selId);
    if (el && p) el.lastChild.textContent = distText(p);
  }
  function showFind() { findBtn.hidden = !(selId && !me && watchId === null && mode === "browse"); }
  // frame the visitor and the house, keeping clear of the map buttons (right)
  // and, on phones, the floating pill and the sheet's rounded edge (bottom)
  function frameBoth(o) {
    const wide = isWide();
    map.fitBounds(L.latLngBounds([me.ll, o.marker.getLatLng()]), {
      paddingTopLeft: [wide ? 60 : 40, wide ? 60 : 70],
      paddingBottomRight: [wide ? 200 : 150, wide ? 60 : 130], maxZoom: 17
    });
  }
  function onPos(pos) {
    const first = !me;
    me = { ll: [pos.coords.latitude, pos.coords.longitude], acc: pos.coords.accuracy };
    if (!meDot) {
      meAcc = L.circle(me.ll, { radius: me.acc, className: "me-acc", interactive: false }).addTo(map);
      meDot = L.marker(me.ll, { icon: meIcon, interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(map);
    } else { meDot.setLatLng(me.ll); meAcc.setLatLng(me.ll).setRadius(me.acc); }
    meAcc.setStyle({ opacity: me.acc > 2000 ? 0 : 1, fillOpacity: me.acc > 2000 ? 0 : .12 });
    locBtn.setAttribute("aria-pressed", "true");
    document.getElementById("toast").hidden = true;
    if (fitOnFix) {
      fitOnFix = false;
      const o = selId && markers.get(selId);
      if (o) frameBoth(o);
      else map.flyTo(me.ll, Math.max(map.getZoom(), 16), { duration: .6 });
    }
    if (first) { renderSheet(); showFind(); } else updateDist();
  }
  function onErr(err) {
    // a hiccup after we already have a fix (tunnel, weak signal): keep the last dot and keep listening
    if (me && !(err && err.code === 1)) return;
    stopWatch();
    if (err && err.code === 1) toast("Location is blocked for this site. Allow it in your browser's settings to see where you are.");
    else toast("Couldn't find your location. Check location services are switched on and try again.");
    showFind();
  }
  function stopWatch() { if (watchId !== null) { try { navigator.geolocation.clearWatch(watchId); } catch (_) {} } watchId = null; }
  function startWatch() {
    if (watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }
  function startLocate() {
    if (!("geolocation" in navigator)) return toast("This browser can't share your location.");
    if (me) { // already showing: frame the visitor (and the house, if one is open)
      const o = selId && markers.get(selId);
      if (o) frameBoth(o);
      else map.flyTo(me.ll, Math.max(map.getZoom(), 16), { duration: .6 });
      return;
    }
    wantWatch = true; fitOnFix = true; findBtn.hidden = true;
    toast("Finding where you are…");
    startWatch();
  }
  locBtn.onclick = startLocate;
  findBtn.onclick = startLocate;
  // save battery: stop following while the page is in the background
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") stopWatch();
    else if (wantWatch && me) startWatch();
  });

  /* ---------- controls ---------- */
  document.getElementById("zin").onclick = () => map.zoomIn();
  document.getElementById("zout").onclick = () => map.zoomOut();
  const fsBtn = document.getElementById("fs");
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  function setFull(on) {
    appEl.classList.toggle("full", on);
    fsBtn.setAttribute("aria-pressed", String(on));
    fsBtn.setAttribute("aria-label", on ? "Exit full screen" : "Full screen map");
    fsBtn.title = on ? "Exit full screen" : "Full screen";
    setTimeout(() => map.invalidateSize(), 50);
  }
  fsBtn.onclick = () => {
    const on = !appEl.classList.contains("full");
    setFull(on);
    try {
      if (on) { const req = appEl.requestFullscreen || appEl.webkitRequestFullscreen; if (req) { const p = req.call(appEl); if (p && p.catch) p.catch(() => {}); } }
      else if (fsEl()) { const ex = document.exitFullscreen || document.webkitExitFullscreen; if (ex) { const p = ex.call(document); if (p && p.catch) p.catch(() => {}); } }
    } catch (_) {}
  };
  const onFsChange = () => { if (!fsEl() && appEl.classList.contains("full")) setFull(false); };
  document.addEventListener("fullscreenchange", onFsChange);
  document.addEventListener("webkitfullscreenchange", onFsChange);
  document.addEventListener("keydown", e => { if (e.key === "Escape" && appEl.classList.contains("full") && !fsEl()) setFull(false); });

  document.getElementById("addBtn").onclick = () => mode === "add" ? cancelAdd() : startAdd("");
  const qIn = document.getElementById("q");
  document.getElementById("go").onclick = () => { qIn.focus(); renderDrop(); };
  qIn.addEventListener("input", () => {
    query = qIn.value;
    if (mode === "add") cancelAdd();
    selId = null; refreshSelection(); renderSheet();
    if (isWide()) { const res = matches(); if (res.length === 1) select(res[0].id, true); }
  });
  qIn.addEventListener("focus", () => { if (mode === "browse" && selId && query.trim()) { selId = null; refreshSelection(); renderSheet(); } else renderDrop(); });
  qIn.addEventListener("keydown", e => { if (e.key === "Escape") { qIn.value = ""; query = ""; renderSheet(); } });
  // tapping anywhere outside the header closes the drop-down
  document.addEventListener("pointerdown", e => { if (!drop.hidden && !e.target.closest("header")) drop.hidden = true; });
  window.matchMedia("(min-width:900px)").addEventListener("change", () => { renderSheet(); map.invalidateSize(); });
  map.on("click", () => { if (mode === "browse" && selId) select(null); });
  if (window.ResizeObserver) new ResizeObserver(() => map.invalidateSize()).observe(mapEl);

  function openFromHash() {
    const m = location.hash.match(/^#h\/([\w-]+)$/);
    if (m && markers.has(m[1])) { select(m[1], false); map.setView(markers.get(m[1]).marker.getLatLng(), 17); }
  }
  window.addEventListener("hashchange", openFromHash);

  /* ---------- boot ---------- */
  (async function boot() {
    await loadListed();
    await loadApproved().catch(() => {});
    syncMarkers(); renderSheet(); openFromHash();
    // refresh the approved list when the tab comes back into view
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible") return;
      await loadApproved(); syncMarkers(); if (mode === "browse") renderSheet();
    });
  })();
})();
