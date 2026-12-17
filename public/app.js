(function () {
  "use strict";

  var products = [];
  var availability = null;
  var selected = {};
  var currentProductId = "";
  var weekOffset = 0;
  var exactAvailable = false;
  var availabilityRequest = 0;
  var calendarRequest = 0;
  var category = "Alles";
  var statusToken = "";
  var staffReady = false;
  var viewIds = ["catalog", "detail", "availability", "loan", "status", "staff"];
  var stateNames = {
    unverified: "Wacht op e-mailbevestiging", unavailable: "Niet meer beschikbaar",
    pending: "Wacht op beoordeling", proposed: "Voorstel gedaan", confirmed: "Gereserveerd",
    issued: "Opgehaald", returned: "Ingeleverd", rejected: "Geannuleerd door iXperium", cancelled: "Geannuleerd"
  };
  var LOCATIONS = {
    playground: {option: "Ophalen in de Playground", short: "Playground"},
    receptie: {option: "Ophalen bij Algemene Receptie", short: "Algemene Receptie"}
  };
  var OPENING_TEXT = "Ophalen en inleveren kan op werkdagen (ma t/m vr) tussen 9.00 en 17.00 uur.";
  var staffData = null;
  var staffTimer = null;
  var staffBusy = false;
  var editingId = "";
  var mailDraft = null;
  function amsParts(value) {
    var parts = {};
    new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Amsterdam", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).formatToParts(new Date(value)).forEach(function (p) { parts[p.type] = p.value; });
    return {day: parts.year + "-" + parts.month + "-" + parts.day, weekday: parts.weekday, minutes: Number(parts.hour) * 60 + Number(parts.minute)};
  }
  function isWeekend(day) { var d = new Date(day + "T12:00:00").getDay(); return d === 0 || d === 6; }
  var CLOSURES = [];
  function closureAt(value) {
    var t = new Date(value).getTime();
    return CLOSURES.find(function (c) { return t >= new Date(c.start).getTime() && t < new Date(c.end).getTime(); }) || null;
  }
  function isOpen(value) {
    if (!value) return false;
    var p = amsParts(new Date(value));
    return ["Sat", "Sun"].indexOf(p.weekday) === -1 && p.minutes >= 540 && p.minutes <= 1020 && !closureAt(value);
  }
  function closedText(start, end) {
    var hit = closureAt(start) || closureAt(end);
    return hit ? "De balie is dan gesloten" + (hit.reason ? " (" + hit.reason + ")" : "") + "." : OPENING_TEXT;
  }
  // Dag helemaal dicht (9:00-17:00 valt binnen een sluiting) of deels dicht.
  function dayClosure(day) {
    var open = new Date(day + "T09:00:00"), close = new Date(day + "T17:00:00");
    var full = null, part = null;
    CLOSURES.forEach(function (c) {
      var s = new Date(c.start), e = new Date(c.end);
      if (s <= open && e >= close) full = c; else if (s < close && e > open) part = c;
    });
    return full ? {full: true, reason: full.reason} : (part ? {full: false, reason: part.reason} : null);
  }
  // Voor de datumkiezer (datetime-picker.js): welke dagen zijn helemaal dicht door een sluiting.
  window.ixperiumDayInfo = function (day) {
    var c = dayClosure(day);
    return c && c.full ? {closed: true, reason: "Gesloten" + (c.reason ? ": " + c.reason : "")} : (c ? {closed: false, reason: "Deels gesloten" + (c.reason ? ": " + c.reason : "")} : null);
  };
  // Vroegste ophaalmoment voor leners (public/pickup-rule.js); beheer heeft geen minimum.
  function earliestPickup() { return window.ixperiumEarliestPickup ? window.ixperiumEarliestPickup() : ""; }
  function pickupOn(day) { var e = earliestPickup(), v = day + "T10:00"; return e && e > v ? e : v; }
  function nextWorkday(day) {
    var d = new Date(day + "T12:00:00");
    do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
    return dateInput(d).slice(0, 10);
  }
  function amsInput(value) {
    var parts = {};
    new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).formatToParts(new Date(value)).forEach(function (p) { parts[p.type] = p.value; });
    return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute;
  }
  function todayKey() { return amsParts(new Date()).day; }

  function el(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return {"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[char];
    });
  }
  function statusName(value) { return stateNames[value] || value; }
  function dateLabel(value) {
    if (!value) return "—";
    var date = new Date(value.length === 16 ? value + ":00" : value);
    return date.toLocaleString("nl-NL", {day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit"});
  }
  function dateInput(date) {
    function pad(n) { return String(n).padStart(2, "0"); }
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }
  function utcInput(value) { return new Date(value).toISOString(); }
  function firstWeekDay() {
    var date = new Date();
    if (date.getHours() >= 10) date.setDate(date.getDate() + 1);
    date.setDate(date.getDate() + weekOffset * 7);
    date.setHours(12, 0, 0, 0);
    return date;
  }
  function showFeedback(id, message, error) {
    var node = el(id);
    node.textContent = message || "";
    node.classList.toggle("error", !!error);
  }
  async function api(path, options) {
    var response = await fetch(path, Object.assign({credentials: "same-origin"}, options || {}));
    var data = await response.json();
    if (!response.ok) throw new Error(data.error || "Er ging iets mis.");
    return data;
  }
  function post(path, data) {
    return api(path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)});
  }
  function showView(view) {
    viewIds.forEach(function (id) { el(id + "-view").classList.toggle("hidden", id !== view); });
    document.querySelectorAll(".nav-button").forEach(function (button) { button.classList.toggle("active", button.dataset.view === view || (button.dataset.view === "catalog" && ["detail", "availability"].indexOf(view) !== -1)); });
    window.scrollTo(0, 0);
    currentView = view; updateCartBar();
    if (view === "staff") loadStaff();
    if (view === "availability") loadCalendar();
    if (view === "loan") { applyCatalogPeriod(); renderProducts(); loadAvailability(); }
    if (view === "catalog" && products.length) renderCatalog();
  }
  function productById(id) { return products.find(function (product) { return product.id === id; }); }
  function tabletName(product) { var n = (product && product.tablet_name) || "iPad"; return n === "iPad" ? "iXperium-iPad" : n; }
  function unitLabel(code) { var m = String(code).match(/(\d+)$/); return m ? "Nr. " + m[1] : code; }
  // Exemplaren met hun apps/licenties; de lener kan er gericht een of meer kiezen.
  function unitPicker(product, inCart) {
    if (!product.units || !inCart) return "";
    var busy = (availability && availability[product.id] && availability[product.id].busy) || [];
    var chosen = inCart.units || [];
    return '<div class="unit-picker"><strong>Kies een specifiek exemplaar <small>(optioneel)</small></strong><small>Zonder keuze krijg je een vrij exemplaar.</small>' + product.units.map(function (u) {
      var isBusy = busy.indexOf(u.code) >= 0, on = chosen.indexOf(u.code) >= 0;
      return '<label class="unit-option' + (isBusy ? " busy" : "") + '"><input type="checkbox" data-unit="' + esc(product.id) + '" value="' + esc(u.code) + '" ' + (on ? "checked" : "") + ' ' + (isBusy && !on ? "disabled" : "") + '> <span><b>' + esc(unitLabel(u.code)) + '</b>' + (isBusy ? ' <em>bezet</em>' : "") + '<small>' + esc(u.apps || "Geen extra apps of licenties") + '</small></span></label>';
    }).join("") + '</div>';
  }
  function unitOverview(product) {
    if (!product.units) return "";
    return '<details class="education-details unit-overview" open><summary>Apps en licenties per exemplaar</summary><ul>' + product.units.map(function (u) { return '<li><b>' + esc(unitLabel(u.code)) + '</b>: ' + esc(u.apps || "geen extra apps of licenties") + '</li>'; }).join("") + '</ul><p class="quiet">Bij je aanvraag kun je een specifiek exemplaar kiezen.</p></details>';
  }
  function selectedItems() {
    return Object.keys(selected).map(function (id) {
      var units = selected[id].units || [];
      var item = {product_id: id, quantity: units.length || selected[id].quantity, tablet: !!selected[id].tablet};
      if (units.length) item.units = units.slice();
      return item;
    });
  }

  // Winkelmandje: bewaard in de browser, zodat het blijft staan als je verder kijkt of de pagina sluit.
  var CART_KEY = "ixperium-mandje", MAX_LINES = 10, MAX_UNITS = 20, lineStatus = {};
  function saveCart() {
    try { window.localStorage.setItem(CART_KEY, JSON.stringify(selected)); } catch (error) { /* privé-venster: alleen in geheugen */ }
    var count = selectedItems().reduce(function (n, i) { return n + i.quantity; }, 0);
    el("cart-count").textContent = count;
    el("cart-nav").classList.toggle("has-items", count > 0);
    el("cart-nav").setAttribute("aria-label", "Mandje, " + count + (count === 1 ? " stuk" : " stuks"));
    updateCartBar();
  }
  // Zwevende balk onderin de catalogus: vanaf elk product snel naar je mandje.
  var currentView = "catalog";
  function updateCartBar() {
    var bar = el("cart-bar"); if (!bar) return;
    var lines = selectedItems(), count = lines.reduce(function (n, i) { return n + i.quantity; }, 0);
    el("cart-bar-text").textContent = "Je mandje: " + lines.length + (lines.length === 1 ? " product" : " producten") + (count > lines.length ? " (" + count + " stuks)" : "");
    bar.classList.toggle("hidden", !lines.length || ["catalog", "detail", "availability"].indexOf(currentView) < 0 || document.body.classList.contains("admin-route"));
  }
  function loadCart() {
    try {
      var raw = JSON.parse(window.localStorage.getItem(CART_KEY) || "{}");
      Object.keys(raw).forEach(function (id) {
        var p = productById(id), line = raw[id];
        if (!p || !p.total || !line) return;
        var units = Array.isArray(line.units) ? line.units.filter(function (c) { return p.units && p.units.some(function (u) { return u.code === c; }); }) : [];
        selected[id] = {quantity: Math.max(1, Math.min(MAX_UNITS, Number(line.quantity) || 1)), tablet: !!line.tablet, units: units};
        if (units.length) selected[id].quantity = units.length;
      });
    } catch (error) { selected = {}; }
    saveCart();
  }
  function cartUnits() { return selectedItems().reduce(function (n, i) { return n + i.quantity; }, 0); }
  function addToCart(id) {
    var p = productById(id);
    if (!p || !p.total) return false;
    if (selected[id]) return true;
    if (Object.keys(selected).length >= MAX_LINES) { window.alert("Je kunt maximaal " + MAX_LINES + " verschillende producten in één aanvraag zetten."); return false; }
    if (cartUnits() >= MAX_UNITS) { window.alert("Je kunt maximaal " + MAX_UNITS + " stuks in één aanvraag zetten."); return false; }
    selected[id] = {quantity: 1, tablet: p.tablet_mode === "optional", units: []};
    saveCart();
    return true;
  }
  // Korte bevestiging na toevoegen; het mandje zelf open je via het icoon in de titelbalk.
  function cartToast(message) {
    var node = el("cart-toast"), nav = el("cart-nav");
    node.textContent = message;
    node.classList.remove("hidden");
    window.clearTimeout(node._timer);
    node._timer = window.setTimeout(function () { node.classList.add("hidden"); }, 2600);
    nav.classList.remove("bump"); void nav.offsetWidth; nav.classList.add("bump");
  }
  function addFromCatalog(id) {
    var p = productById(id); if (!p) return false;
    if (selected[id]) { cartToast(p.name + " zit al in je mandje. Aantal aanpassen doe je in het mandje."); return false; }
    if (!addToCart(id)) return false;
    cartToast("✓ " + p.name + " staat in je mandje");
    return true;
  }
  // Heeft de lener in de catalogus al een periode gekozen, dan geldt die ook voor het mandje.
  function applyCatalogPeriod() {
    var chosen = catPeriod();
    if (chosen) { el("start-input").value = chosen.start; el("end-input").value = chosen.end; }
  }

  function renderCategories() {
    var categories = ["Alles"].concat(Array.from(new Set(products.map(function (product) { return product.category; }))));
    el("category-list").innerHTML = categories.map(function (name) {
      return '<button type="button" class="chip ' + (category === name ? "active" : "") + '" data-category="' + esc(name) + '">' + esc(name) + "</button>";
    }).join("");
  }
  function productImage(product) {
    var src = /^https:\/\//.test(product.image || "") ? product.image : "/assets/" + encodeURIComponent(product.image || "");
    return product.image ? '<img src="' + esc(src) + '" alt="' + esc(product.name) + '">' : '<span class="tablet-icon" aria-hidden="true">' + (product.kind === "software" ? "◈" : "▣") + '</span>';
  }
  // Catalogus per periode: wat is er vrij tussen ophalen en inleveren?
  var catAvail = null, catRequest = 0;
  function catPeriod() {
    var s = el("cat-start").value, e = el("cat-end").value;
    return s && e && e > s && new Date(s).getTime() > Date.now() - 60000 && isOpen(s) && isOpen(e) ? {start: s, end: e} : null;
  }
  async function loadCatalogAvailability() {
    var s = el("cat-start").value, e = el("cat-end").value;
    el("cat-clear").classList.toggle("hidden", !s && !e);
    if (s && (!e || e <= s)) { var d = s.slice(0, 10); el("cat-end").value = nextWorkday(d) + "T" + s.slice(11, 16); e = el("cat-end").value; }
    var request = ++catRequest;
    catAvail = null;
    if (!s || !e) { el("cat-status").textContent = "Kies een periode om te zien wat er dan vrij is. Ophalen en inleveren kan op werkdagen tussen 9.00 en 17.00 uur."; el("cat-status").classList.remove("cat-error"); renderCatalog(); return; }
    if (new Date(s).getTime() < Date.now() - 60000) { setCatStatus("Kies een ophaalmoment in de toekomst.", true); renderCatalog(); return; }
    if (!isOpen(s) || !isOpen(e)) { setCatStatus(closedText(s, e) + " Pas je ophaal- of inlevermoment aan.", true); renderCatalog(); return; }
    setCatStatus("Beschikbaarheid laden…", false);
    try {
      var data = await api("/api/availability?start=" + encodeURIComponent(utcInput(s)) + "&end=" + encodeURIComponent(utcInput(e)));
      if (request !== catRequest) return;
      catAvail = data.availability || {};
      var free = products.filter(function (p) { return catAvail[p.id] && catAvail[p.id].free > 0; }).length;
      setCatStatus(free + " van de " + products.filter(function (p) { return p.total; }).length + " materialen zijn vrij van " + dateLabel(s) + " tot " + dateLabel(e) + ". Klik op een product om het voor deze periode aan te vragen.", false);
    } catch (error) { if (request === catRequest) setCatStatus("Beschikbaarheid kon niet worden geladen.", true); }
    renderCatalog();
  }
  function setCatStatus(text, error) { el("cat-status").textContent = text; el("cat-status").classList.toggle("cat-error", !!error); }
  function catBadge(product) {
    if (!catAvail) return "";
    if (!product.total) return '<span class="avail-badge muted">Online lenen volgt later</span>';
    var a = catAvail[product.id] || {free: 0, total: product.total};
    if (a.free > 0) return '<span class="avail-badge free">' + a.free + ' van ' + a.total + ' vrij</span>';
    return '<span class="avail-badge full">' + (a.tablet_limited ? "Niet vrij (tablet bezet)" : "Niet vrij") + '</span>';
  }
  function renderCatalog() {
    var only = catAvail && el("cat-only").checked;
    var shown = products.filter(function (product) {
      if (!(category === "Alles" || product.category === category)) return false;
      return !only || (product.total && catAvail[product.id] && catAvail[product.id].free > 0);
    });
    el("catalog-grid").innerHTML = shown.length ? shown.map(function (product) {
      return '<article class="product-card"><div class="product-image">' + productImage(product) + '</div><div class="product-body"><span class="product-category">' + esc(product.category) + '</span><h3>' + esc(product.name) + '</h3><p>' + esc(product.one_liner || product.description) + '</p>' + catBadge(product) + '<div class="card-actions"><button type="button" class="small-button" data-open="' + esc(product.id) + '">Bekijk product →</button>' + (product.total ? '<button type="button" class="small-button add-button' + (selected[product.id] ? " in-cart" : "") + '" data-add="' + esc(product.id) + '">' + (selected[product.id] ? "✓ In mandje" : "+ Mandje") + '</button>' : "") + '</div></div></article>';
    }).join("") : '<p class="quiet">Er is in deze periode niets vrij in deze categorie. Kies een andere periode of categorie.</p>';
  }
  function openProduct(id) {
    var product = productById(id);
    if (!product) return;
    var chosen = catPeriod();
    if (chosen) { el("start-input").value = chosen.start; el("end-input").value = chosen.end; }
    currentProductId = id;
    availability = null;
    weekOffset = 0;
    var description = product.description;
    var education = product.education ? '<details class="education-details"><summary>In het onderwijs</summary><p>' + esc(product.education) + '</p></details>' : "";
    var tabletNote = product.kind === "software" ? "Bij deze app wordt automatisch een geschikte " + (product.device_name || "apparaat") + " gereserveerd. De licentie moet voor de hele leenperiode geldig zijn." : (product.tablet_mode === "required" ? "Bij dit product hoort verplicht een " + tabletName(product) + " (vanwege de app of licentie). Die reserveren we automatisch mee." : (product.tablet_mode === "optional" ? "We reserveren standaard een " + tabletName(product) + " mee. Gebruik je liever je eigen telefoon of tablet? Dan kun je de " + tabletName(product) + " bij je aanvraag uitzetten." : ""));
    el("availability-product").innerHTML = '<div class="detail-layout"><div class="detail-image">' + productImage(product) + '</div><div class="detail-copy"><span class="product-category">' + esc(product.category) + '</span><h1>' + esc(product.name) + '</h1><p>' + esc(description) + '</p>' + education + unitOverview(product) + (tabletNote ? '<p class="tablet-note">' + esc(tabletNote) + '</p>' : "") + '</div></div>';
    var bookable = !!product.total;
    el("start-loan").disabled = !bookable;
    setStartLoanLabel(product);
    showView("availability");
  }
  function setStartLoanLabel(product) {
    var button = el("start-loan"), inCart = !!selected[product.id];
    button.textContent = product.total ? (inCart ? "✓ In je mandje" : "+ In mandje") : "Online lenen volgt later";
    button.classList.toggle("in-cart", inCart);
  }
  function startLoan() {
    var current = productById(currentProductId);
    if (!current || !current.total) return;
    addFromCatalog(currentProductId);
    setStartLoanLabel(current);
  }
  function renderProducts() {
    var ids = Object.keys(selected).filter(function (id) { return productById(id); });
    var units = cartUnits();
    el("product-grid").innerHTML = ids.length ? ids.map(function (id) {
      var product = productById(id), inCart = selected[id];
      var known = availability && availability[id] && availability[id].total !== null;
      var free = known ? availability[id].free : null;
      var picked = inCart.units && inCart.units.length;
      var tablet = "";
      if (product.kind === "software") tablet = '<div class="tablet-row">✓ Geschikte ' + esc(product.device_name || "apparaat") + ' inbegrepen</div>';
      if (product.tablet_mode === "required") tablet = '<div class="tablet-row">✓ ' + esc(tabletName(product)) + ' gaat verplicht mee (app of licentie)</div>';
      if (product.tablet_mode === "optional") tablet = '<label class="tablet-row"><input type="checkbox" data-optional="' + esc(id) + '" ' + (inCart.tablet ? "checked" : "") + '> <span>' + esc(tabletName(product)) + ' meenemen <small>Zet uit als je je eigen telefoon of tablet gebruikt.</small></span></label>';
      var st = lineStatus[id];
      var badge = st === false ? '<span class="avail-badge no">Niet vrij in deze periode</span>' : (st === "combo" ? '<span class="avail-badge no">Niet genoeg tablets voor alles samen</span>' : (known ? '<span class="avail-badge ' + (free > 0 ? "ok" : "no") + '">' + free + ' van ' + availability[id].total + ' vrij</span>' : ""));
      return '<article class="cart-row' + (st === false || st === "combo" ? " problem" : "") + '"><div class="cart-image">' + productImage(product) + '</div><div class="cart-body"><div class="cart-head"><div><span class="product-category">' + esc(product.category) + '</span><h3>' + esc(product.name) + '</h3></div>' + badge + '</div>' +
        '<div class="quantity-row">Aantal <button type="button" data-minus="' + esc(id) + '" aria-label="Minder ' + esc(product.name) + '" ' + (picked || inCart.quantity <= 1 ? "disabled" : "") + '>−</button><strong>' + inCart.quantity + '×</strong><button type="button" data-plus="' + esc(id) + '" aria-label="Meer ' + esc(product.name) + '" ' + (picked || units >= MAX_UNITS || inCart.quantity >= (product.total || 1) || (known && inCart.quantity >= free) ? "disabled" : "") + '>+</button><button type="button" class="link-button remove-line" data-remove="' + esc(id) + '">Verwijderen</button></div>' +
        tablet + unitPicker(product, inCart) + '</div></article>';
    }).join("") : '<div class="cart-empty"><p>Je mandje is nog leeg.</p><button type="button" class="primary-button" data-view-catalog>Bekijk de materialen →</button></div>';
    saveCart();
    renderSummary();
  }
  // "Let op bij dit product" (blad Producten kolom W/X): opvallend blok met verplicht vinkje vóór versturen.
  var noticeAcks = {};
  function noticeProducts() {
    return selectedItems().map(function (i) { return productById(i.product_id); }).filter(function (p) { return p && p.notice; });
  }
  function renderNotices() {
    var box = el("notice-acks"); if (!box) return;
    box.innerHTML = noticeProducts().map(function (p) {
      return '<div class="notice-block" role="note"><strong class="notice-title">⚠️ Let op bij ' + esc(p.name) + '</strong><p>' + esc(p.notice) + '</p><label class="notice-ack"><input type="checkbox" required data-notice-ack="' + esc(p.id) + '"' + (noticeAcks[p.id] ? " checked" : "") + '> <span>' + esc(p.notice_ack) + '</span></label></div>';
    }).join("");
  }
  function missingNotices() { return noticeProducts().filter(function (p) { return !noticeAcks[p.id]; }); }
  function renderSummary() {
    renderNotices();
    var items = selectedItems();
    if (!items.length) {
      el("selection-summary").innerHTML = '<p class="quiet">Je mandje is leeg. Voeg eerst materiaal toe.</p>';
      return;
    }
    el("selection-summary").innerHTML = items.map(function (item) {
      var product = productById(item.product_id);
      var note = product.kind === "software" ? "Inclusief geschikte " + (product.device_name || "apparaat") : (product.tablet_mode === "required" ? "Inclusief " + tabletName(product) + " (verplicht)" : (product.tablet_mode === "optional" ? (item.tablet ? "Inclusief " + tabletName(product) : "Zonder tablet, eigen apparaat") : ""));
      if (item.units) note = (note ? note + " · " : "") + "Gekozen: " + item.units.map(unitLabel).join(", ");
      return '<div class="selection-row"><div><strong>' + esc(product.name) + '</strong>' + (note ? '<small>' + esc(note) + '</small>' : "") + '</div><strong>' + item.quantity + '×</strong></div>';
    }).join("") + '<p class="selection-period"><strong>Ophalen:</strong> ' + esc(dateLabel(el("start-input").value)) + '<br><strong>Inleveren:</strong> ' + esc(dateLabel(el("end-input").value)) + '</p>';
  }
  async function loadCalendar() {
    var request = ++calendarRequest;
    var pid = currentProductId;
    var product = productById(pid);
    if (!product) return;
    var first = firstWeekDay();
    var from = dateInput(first).slice(0, 10);
    var last = new Date(first);
    last.setDate(last.getDate() + 6);
    el("week-range").textContent = first.toLocaleDateString("nl-NL", {day: "numeric", month: "long"}) + " – " + last.toLocaleDateString("nl-NL", {day: "numeric", month: "long", year: "numeric"});
    el("week-prev").disabled = weekOffset === 0;
    el("day-strip").innerHTML = '<p class="quiet">Beschikbaarheid laden…</p>';
    showFeedback("week-feedback", "");
    try {
      var data = await api("/api/calendar?product=" + encodeURIComponent(pid) + "&from=" + from);
      if (request !== calendarRequest) return;
      el("day-strip").innerHTML = data.days.slice(0, 7).map(function (day) {
        var d = new Date(day.date + "T12:00:00");
        var weekday = d.toLocaleDateString("nl-NL", {weekday: "short"});
        var label = d.toLocaleDateString("nl-NL", {day: "numeric", month: "short"});
        var shut = dayClosure(day.date);
        var tooSoon = day.date < earliestPickup().slice(0, 10);
        var closed = isWeekend(day.date) || !!(shut && shut.full) || tooSoon;
        var unknown = !closed && (product.total === null || day.free === null);
        var state = closed ? "gesloten" : (unknown ? "onbekend" : (day.free ? "vrij" : "niet vrij"));
        var labelText = tooSoon && !isWeekend(day.date) ? "Te kort van tevoren" : closed ? (shut && shut.reason ? "Gesloten: " + shut.reason : "Gesloten") : (shut ? "Deels gesloten" + (shut.reason ? " (" + shut.reason + ")" : "") + " · " : "") + (unknown ? "Beschikbaarheid nog niet bekend" : (day.free ? day.free + " vrij" : "Niet vrij"));
        return '<button type="button" class="day-card ' + (closed ? "full closed" : (unknown ? "unknown" : (day.free ? "" : "full"))) + '" ' + (closed ? "disabled " : "") + 'data-day="' + day.date + '" aria-label="' + esc(label + ": " + labelText) + '"><small>' + esc(weekday) + '</small><strong>' + esc(label) + '</strong><span>' + esc(labelText) + '</span><small class="sr-only">' + state + '</small></button>';
      }).join("");
    } catch (error) { if (request === calendarRequest) { el("day-strip").innerHTML = '<p class="quiet">Beschikbaarheid nog niet bekend.</p>'; showFeedback("week-feedback", "Het weekoverzicht kon niet worden geladen.", true); } }
  }
  async function loadAvailability() {
    var request = ++availabilityRequest;
    var start = el("start-input").value, end = el("end-input").value;
    exactAvailable = false;
    availability = null;
    el("request-form").querySelector("button[type=submit]").disabled = true;
    if (!start || !end || end <= start || new Date(start).getTime() < Date.now() - 60000) {
      el("exact-availability").textContent = "Kies een toekomstig ophaalmoment en een later inlevermoment.";
      el("exact-availability").classList.add("unavailable");
      renderProducts();
      return;
    }
    if (start < earliestPickup()) {
      el("exact-availability").textContent = window.ixperiumPickupText + " Ophalen kan op zijn vroegst " + dateLabel(earliestPickup()) + ".";
      el("exact-availability").classList.add("unavailable");
      renderProducts();
      return;
    }
    if (!isOpen(start) || !isOpen(end)) {
      el("exact-availability").textContent = closedText(start, end) + " Pas je ophaal- of inlevermoment aan.";
      el("exact-availability").classList.add("unavailable");
      renderProducts();
      return;
    }
    el("exact-availability").textContent = "Volledige combinatie controleren…";
    el("exact-availability").classList.remove("unavailable");
    try {
      var data = await api("/api/availability?start=" + encodeURIComponent(utcInput(start)) + "&end=" + encodeURIComponent(utcInput(end)));
      if (request !== availabilityRequest) return;
      availability = data.availability;
      renderProducts();
      var items = selectedItems();
      lineStatus = {};
      if (!items.length) { renderProducts(); el("exact-availability").textContent = "Je mandje is leeg. Voeg eerst materiaal toe."; el("exact-availability").classList.add("unavailable"); return; }
      var check = await post("/api/availability", {start: utcInput(start), end: utcInput(end), items: items});
      if (request !== availabilityRequest) return;
      exactAvailable = check.available;
      (check.lines || []).forEach(function (l) { lineStatus[l.product_id] = l.combined ? "combo" : l.ok; });
      renderProducts();
      el("exact-availability").textContent = check.available ? (items.length > 1 ? "Alles in je mandje is vrij voor deze periode." : "Vrij voor deze periode.") + " Na je klik op de bevestigingsmail is de reservering definitief." : cartProblem(items, check);
      el("exact-availability").classList.toggle("unavailable", !check.available);
      el("request-form").querySelector("button[type=submit]").disabled = !check.available;
    } catch (error) {
      if (request !== availabilityRequest) return;
      availability = null;
      renderProducts();
      el("exact-availability").textContent = "Beschikbaarheid nog niet bekend. Probeer het opnieuw.";
      el("exact-availability").classList.add("unavailable");
    }
  }

  // "maar 1 van 3 vrij" of welk gekozen exemplaar bezet is, als de beschikbaarheid per product bekend is.
  function freeNote(item) {
    var a = availability && availability[item.product_id];
    if (!a || a.total === null || a.total === undefined) return "";
    var taken = (item.units || []).filter(function (c) { return (a.busy || []).indexOf(c) >= 0; });
    if (taken.length) return taken.map(unitLabel).join(", ") + (taken.length === 1 ? " is" : " zijn") + " bezet";
    return a.free < item.quantity ? "maar " + a.free + " van " + a.total + " vrij" : "";
  }
  function cartProblem(items, check) {
    var lines = check.lines || [];
    var first = productById(items[0].product_id);
    if (items.length === 1) {
      if (check.without_tablet) return "Het materiaal is vrij, maar er is in deze periode geen " + tabletName(first) + " beschikbaar. Zet de " + tabletName(first) + " uit als je je eigen telefoon of tablet gebruikt, of kies een andere periode.";
      if (check.tablet_missing) return "Het materiaal is vrij, maar de bijbehorende " + tabletName(first) + " is in deze periode al uitgeleend. Zonder die tablet kan het niet mee; kies een andere periode.";
      return (first ? first.name : "Dit product") + " is niet " + (freeNote(items[0]) || "(in dit aantal) vrij") + " in deze periode. Kies een andere periode of pas het aantal aan.";
    }
    if (lines.length && lines.every(function (l) { return l.combined; })) return "Elk product is los vrij, maar er zijn niet genoeg tablets voor alles tegelijk. Zet bij een product de iPad uit, haal iets uit je mandje of kies een andere periode.";
    var bad = lines.filter(function (l) { return !l.ok; }).map(function (l) { var p = productById(l.product_id); var it = items.find(function (i) { return i.product_id === l.product_id; }); return (p ? p.name : l.product_id) + (l.without_tablet ? " (wel zonder iPad)" : (l.tablet_missing ? " (tablet bezet)" : (it && freeNote(it) ? " (" + freeNote(it) + ")" : ""))); });
    return "Niet alles is vrij in deze periode: " + bad.join(", ") + ". Pas het aantal aan, haal het uit je mandje of kies een andere periode. We reserveren alleen als alles tegelijk vrij is.";
  }
  async function submitRequest(event) {
    event.preventDefault();
    var items = selectedItems();
    if (!items.length) return showFeedback("request-feedback", "Kies eerst een materiaal.", true);
    if (!exactAvailable) return showFeedback("request-feedback", "Controleer eerst de beschikbaarheid van de volledige combinatie.", true);
    var unread = missingNotices();
    if (unread.length) { var first = document.querySelector('[data-notice-ack="' + unread[0].id + '"]'); if (first) first.focus(); return showFeedback("request-feedback", "Vink bij \"Let op\" aan dat je de waarschuwing voor " + unread.map(function (p) { return p.name; }).join(" en ") + " hebt gelezen.", true); }
    var button = el("request-form").querySelector("button[type=submit]");
    button.disabled = true;
    showFeedback("request-feedback", "Aanvraag wordt klaargezet…");
    try {
      var check = await post("/api/availability", {start: utcInput(el("start-input").value), end: utcInput(el("end-input").value), items: items});
      if (!check.available) throw new Error("Niet alles in je mandje is intussen nog vrij. Controleer je mandje of kies een andere periode.");
      var data = await post("/api/request", {
        name: el("name-input").value, email: el("email-input").value, purpose: el("purpose-input").value,
        start: utcInput(el("start-input").value), end: utcInput(el("end-input").value), items: items,
        acks: noticeProducts().map(function (p) { return p.id; })
      });
      selected = {}; lineStatus = {}; noticeAcks = {};
      renderProducts();
      exactAvailable = false;
      el("exact-availability").textContent = "Je aanvraag " + data.id + " is verstuurd. Je mandje is weer leeg.";
      el("exact-availability").classList.remove("unavailable");
      showFeedback("request-feedback", data.message);
      button.disabled = true;
      return;
    } catch (error) { showFeedback("request-feedback", error.message, true); }
    button.disabled = false;
  }

  async function showStatus() {
    showView("status");
    el("status-content").textContent = "Aanvraag laden…";
    try {
      var data = await api("/api/request?token=" + encodeURIComponent(statusToken));
      var req = data.request;
      var units = "";
      var actions = "";
      if (["pending", "confirmed"].indexOf(req.status) !== -1) actions += '<button class="secondary-button" type="button" data-status-action="cancel">Reservering annuleren</button>';
      var badge = req.overdue ? "Te laat" : (req.status === "confirmed" && req.prepared ? "Ligt klaar" : statusName(req.status));
      var explain = {
        pending: "Een medewerker bekijkt je aanvraag.",
        confirmed: req.prepared ? "Je materiaal ligt klaar. Je kunt het ophalen op het afgesproken moment." : "Je reservering staat vast. We leggen het materiaal voor je klaar.",
        issued: req.overdue ? "De inlevertijd is voorbij. Breng het materiaal zo snel mogelijk terug." : "Je hebt het materiaal opgehaald. Vergeet niet om het op tijd in te leveren.",
        returned: "Bedankt voor het terugbrengen!",
        rejected: "Je reservering is door iXperium geannuleerd." + (req.note ? " Reden: " + req.note : ""),
        cancelled: "Je hebt deze reservering geannuleerd.",
        unavailable: "De gevraagde periode was helaas niet meer vrij."
      }[req.status] || "";
      el("status-content").innerHTML = '<span class="status-badge ' + (req.overdue ? "overdue" : "") + '">' + esc(badge) + '</span><h2>Reservering ' + esc(req.id) + '</h2><p>Voor ' + esc(req.name) + '. ' + esc(explain) + '</p><div class="status-detail"><div><small>Ophalen</small><strong>' + esc(dateLabel(req.start)) + '</strong></div><div><small>Inleveren</small><strong>' + esc(dateLabel(req.end)) + '</strong></div></div><h3>Materialen</h3><ul>' + req.items.map(function (item) { return '<li>' + item.quantity + '× ' + esc(item.name) + (item.tablet ? " + iXperium-iPad" : "") + (item.units && item.units.length ? " (" + esc(item.units.map(unitLabel).join(", ")) + ")" : "") + '</li>'; }).join("") + '</ul>' + units + '<p class="quiet">Ophalen en terugbrengen gebeurt bij ' + esc(req.location_name || "de iXperium Playground") + ', op werkdagen tussen 9.00 en 17.00 uur.</p><div class="status-actions">' + actions + '</div><p id="status-feedback" class="feedback" role="status"></p>';
    } catch (error) { el("status-content").textContent = error.message; }
  }
  async function statusAction(action) {
    if (action === "cancel" && !window.confirm("Wil je deze reservering annuleren?")) return;
    try { await post("/api/request/action", {token: statusToken, action: action}); await showStatus(); }
    catch (error) { showFeedback("status-feedback", error.message, true); }
  }

  var resetToken = "";
  async function loadStaff() {
    try {
      var data = await api("/api/staff/requests");
      staffReady = true;
      el("staff-login").classList.add("hidden");
      el("staff-dashboard").classList.remove("hidden");
      showTab(focusCode ? "requests" : "overview");
      renderStaffRequests(data);
      if (!focusCode) loadOverview(false);
      startStaffTimer();
      if (isAdmin()) await loadInventory();
    } catch (error) {
      staffReady = false;
      if (!resetToken) el("staff-login").classList.remove("hidden");
      el("staff-dashboard").classList.add("hidden");
    }
  }
  function startStaffTimer() {
    if (staffTimer) return;
    staffTimer = window.setInterval(function () { if (!document.hidden) refreshStaff(false); }, 60000);
  }
  async function refreshStaff(manual) {
    if (!staffReady || staffBusy || editingId || mailDraft) return;
    if (document.activeElement && document.activeElement.matches && document.activeElement.matches("#staff-requests input")) return;
    if (currentTab === "overview") loadOverview(true);
    try { renderStaffRequests(await api("/api/staff/requests")); if (manual) staffToast("Werklijst bijgewerkt."); }
    catch (error) { if (/Log/.test(error.message)) loadStaff(); else staffToast(error.message, true); }
  }
  function staffToast(message, error) {
    var node = el("staff-toast");
    node.textContent = message;
    node.classList.toggle("error", !!error);
    node.classList.remove("hidden");
    window.clearTimeout(node._timer);
    node._timer = window.setTimeout(function () { node.classList.add("hidden"); }, error ? 12000 : 5000);
  }
  function timeOnly(value) { return new Date(value).toLocaleTimeString("nl-NL", {timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit"}); }
  function dayWord(value) {
    var day = amsParts(value).day, today = todayKey();
    if (day === today) return "Vandaag " + timeOnly(value);
    if (day === nextWorkday(today) && !isWeekend(day)) {
      var tomorrow = new Date(today + "T12:00:00"); tomorrow.setDate(tomorrow.getDate() + 1);
      if (dateInput(tomorrow).slice(0, 10) === day) return "Morgen " + timeOnly(value);
    }
    return new Date(value).toLocaleString("nl-NL", {timeZone: "Europe/Amsterdam", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
  }
  // Workshop in het iXperium: geen klaarleggen of meegeven, na bevestigd alleen Afronden. Extern: vervoer regelen.
  function inhouse(req) { return req.kind === "workshop" && req.workshop_location === "ixperium"; }
  function external(req) { return req.kind === "workshop" && req.workshop_location === "extern"; }
  function externalText(req) { return "Extern" + (req.workshop_place ? ": " + req.workshop_place : ""); }
  function staffCard(req, kind) {
    var id = esc(req.id);
    var units = req.units.length ? '<div class="unit-chips">' + req.units.map(function (u) { return '<span class="unit-chip' + (u.ok === false ? " broken" : "") + '"' + (u.ok === false ? ' title="Niet inzetbaar"' : "") + '>' + esc(u.code) + (u.ok === false ? " · " + esc(STATUS_LABEL[u.status] || u.status || "niet inzetbaar") : "") + '</span>'; }).join("") + '</div>' : "";
    var items = req.items.map(function (item) { return item.quantity + "× " + esc(item.name) + (item.tablet ? " + iPad" : ""); }).join(" · ");
    var when = kind === "inhouse" ? '<strong class="when">Workshop: ' + esc(dayWord(req.start)) + '</strong>' : kind === "issued" || kind === "late" ? '<strong class="when ' + (kind === "late" ? "late" : "") + '">Inleveren: ' + esc(dayWord(req.end)) + '</strong>' : '<strong class="when">Ophalen: ' + esc(dayWord(req.start)) + '</strong>';
    var meta = [];
    if (req.prepared && req.status === "confirmed") meta.push("Klaargelegd" + (req.prepared_by ? " door " + esc(req.prepared_by) : ""));
    if (req.issued_at) meta.push("Meegegeven " + esc(dayWord(req.issued_at)));
    if (req.returned_at) meta.push("Ingeleverd " + esc(dayWord(req.returned_at)) + (req.return_note ? ": " + esc(req.return_note) : ""));
    if (req.status === "rejected" && req.staff_note) meta.push("Reden: " + esc(req.staff_note));
    var btn = function (action, label, primary) { return '<button type="button" class="' + (primary ? "primary-button" : "secondary-button") + '" data-staff-action="' + action + '" data-id="' + id + '">' + label + '</button>'; };
    var note = '<input type="text" class="staff-note" data-note-for="' + id + '" maxlength="300" placeholder="' + (kind === "issued" || kind === "late" ? "Opmerking bij inleveren (optioneel)" : "Reden bij annuleren (optioneel)") + '">';
    var actions = "";
    var nextStep = '<span class="next-step">Volgende stap:</span>';
    var place = req.kind === "workshop" ? "" : '<select class="staff-location" data-location-for="' + id + '" aria-label="Plek van ophalen en inleveren" title="Waar haalt de lener het op en levert die het in? Dit komt in de mail.">' + Object.keys(LOCATIONS).map(function (k) { return '<option value="' + k + '"' + ((req.location || "playground") === k ? " selected" : "") + '>' + esc(LOCATIONS[k].option) + '</option>'; }).join("") + '</select>';
    if (kind === "prepare") actions = nextStep + place + btn("prepare", "Klaarleggen →", true) + btn("issue", "Meegeven") + btn("reject", "Annuleren") + note;
    if (kind === "ready") actions = nextStep + btn("issue", "Meegeven →", true) + btn("unprepare", "Toch niet klaar") + btn("reject", "Annuleren") + note;
    if (kind === "issued" || kind === "late") actions = nextStep + btn("return", "Innemen →", true) + note;
    if (kind === "pending") actions = btn("approve", "Goedkeuren", true) + btn("reject", "Afwijzen") + note;
    if (kind === "closure") actions = btn("ack_closure", "Laten staan") + btn("reject", "Annuleren") + note;
    if (req.closure_issue && kind === "closure") meta.push((req.closure_issue.pickup ? "Ophalen" : "") + (req.closure_issue.pickup && req.closure_issue.return ? " en " : "") + (req.closure_issue.return ? (req.closure_issue.pickup ? "inleveren" : "Inleveren") : "") + " valt in sluiting" + (req.closure_issue.reason ? ": " + esc(req.closure_issue.reason) : ""));
    if (req.closure_issue && req.closure_issue.acked) meta.push("Sluiting bewust laten staan" + (req.closure_ack_by ? " door " + esc(req.closure_ack_by) : ""));
    if (kind === "inhouse") actions = nextStep + btn("complete", "Afronden →", true) + btn("reject", "Annuleren") + note.replace("Reden bij annuleren (optioneel)", "Opmerking bij afronden of reden bij annuleren (optioneel)");
    if (kind === "issue") actions = btn("reassign", "Ander exemplaar kiezen", true) + btn("ack_unit_issue", "Laten staan") + btn("reject", "Annuleren") + note;
    if (actions) actions = actions.replace("<input", btn("edit", "Wijzigen") + "<input");
    if (req.kind === "workshop") actions = actions.replace("<input", btn("copy", "Kopiëren") + "<input") || '<div class="status-actions">' + btn("copy", "Kopiëren naar ander moment") + '</div>';
    if (req.unit_issue && req.unit_issue.acked) meta.push("Niet-inzetbaar exemplaar bewust laten staan" + (req.unit_issue_ack_by ? " door " + esc(req.unit_issue_ack_by) : ""));
    if (req.purpose) meta.push("Opleiding/doel: " + esc(req.purpose));
    if (inhouse(req)) meta.push("In het iXperium Sport en Bewegen");
    if (req.kind === "workshop" && !req.workshop_location && ["confirmed", "issued"].indexOf(req.status) !== -1) meta.push("Plek nog niet gekozen (kies via Wijzigen)");
    if (req.status === "returned" && inhouse(req)) meta = meta.map(function (m) { return m.indexOf("Ingeleverd ") === 0 ? "Afgerond " + m.slice(11) : m; });
    if (req.created_by) meta.push("Geplaatst door " + esc(req.created_by));
    if (req.modified_at) meta.push("Gewijzigd " + esc(dayWord(req.modified_at)) + (req.modified_by ? " door " + esc(req.modified_by) : ""));
    var editing = editingId === req.id || !!(mailDraft && mailDraft.id === req.id);
    if (editingId === req.id) actions = editForm(req);
    if (mailDraft && mailDraft.id === req.id) actions = mailPanel();
    var finished = kind === "inhouse" && new Date(req.end) < new Date();
    var badge = req.overdue ? "Te laat" : finished ? "Voorbij, nog afronden" : (req.status === "confirmed" && req.prepared ? "✓ Ligt klaar" : (req.status === "confirmed" ? "✓ Bevestigd" : statusName(req.status)));
    var badgeClass = req.overdue || finished ? "overdue" : (req.status === "confirmed" ? (req.prepared ? "ready" : "done-step") : "");
    var placeTag = req.kind !== "workshop" && req.location === "receptie" && kind !== "prepare" && ["confirmed", "issued"].indexOf(req.status) !== -1 ? '<span class="location-tag" title="De lener haalt het op en levert het in bij de Algemene Receptie">📍 ' + esc(LOCATIONS.receptie.short) + '</span>' : "";
    if (external(req) && ["confirmed", "issued"].indexOf(req.status) !== -1) placeTag = '<span class="location-tag extern-tag" title="Workshop buiten het iXperium: denk aan vervoer van het materiaal">🚐 ' + esc(externalText(req)) + ' · vervoer regelen</span>';
    if (external(req) && ["confirmed", "issued"].indexOf(req.status) === -1) meta.push(esc(externalText(req)));
    var contact = req.kind === "workshop" && (req.contact_name || req.contact_email) ? ' · Collega: ' + (req.contact_email ? '<a href="mailto:' + esc(req.contact_email) + '">' + esc(req.contact_name || req.contact_email) + '</a>' : esc(req.contact_name)) : "";
    return '<article class="request-card kind-' + kind + '" id="req-' + id + '"><div class="card-top"><span class="status-badge ' + badgeClass + '">' + esc(badge) + '</span>' + placeTag + when + '</div><h3>' + (req.kind === "workshop" ? '<span class="workshop-tag">Workshop</span> ' : "") + esc(req.name) + ' <small>' + id + '</small></h3><p>' + items + (req.kind === "workshop" ? contact : ' · <a href="mailto:' + esc(req.email) + '">' + esc(req.email) + '</a>') + '<br>' + esc(dayWord(req.start)) + ' → ' + esc(dayWord(req.end)) + '</p>' + units + (meta.length ? '<p class="quiet">' + meta.join(" · ") + '</p>' : "") + (actions ? '<div class="status-actions' + (editing ? ' edit-mode' : '') + '">' + actions + '</div>' : "") + '</article>';
  }
  function productMode(id) {
    var p = ((staffData && staffData.products) || []).find(function (x) { return x.id === id; });
    return p ? p.tablet_mode : "none";
  }
  // Regels (producten) bewerken bij Wijzigen en Reservering plaatsen: product, aantal, iPad en eventueel exemplaren.
  function staffProducts() { return (staffData && staffData.products) || []; }
  function lineRowHtml(line, index, opts) {
    var list = staffProducts();
    if (line.product_id && !list.some(function (p) { return p.id === line.product_id; })) list = list.concat([{id: line.product_id, name: line.name || line.product_id}]);
    var product = list.find(function (p) { return p.id === line.product_id; }) || {};
    var dis = opts.disabled ? " disabled" : "";
    var options = list.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === line.product_id ? " selected" : "") + '>' + esc(p.name) + (p.total ? " (" + p.total + " in totaal)" : "") + '</option>'; }).join("");
    var units = line.units || [];
    var mode = product.tablet_mode || "none";
    var tablet = mode === "optional" ? '<label class="tablet-edit"><input name="lt" type="checkbox"' + (line.tablet ? " checked" : "") + dis + '> iPad meegeven</label>' : (mode === "required" ? '<p class="quiet line-note">Tablet gaat verplicht mee.</p>' : "");
    var busy = (opts.busy && opts.busy[line.product_id]) || [], own = opts.own || [];
    // Meegegeven: alle exemplaren tonen (ook als er maar één inzetbaar is) plus wat de lener nu heeft, ook als dat niet inzetbaar is.
    var pickList = product.units;
    if (opts.issued && line.product_id !== "ix-ipad") {
      pickList = (product.all_units || product.units || []).slice();
      (opts.ownUnits || []).forEach(function (u) {
        if (u.product_id === line.product_id && !pickList.some(function (x) { return x.code === u.code; })) pickList.push({code: u.code, apps: "", broken: u.ok === false, status: u.status});
      });
      pickList.sort(function (a, b) { return a.code.localeCompare(b.code); });
      if (pickList.length < 2) pickList = null;
    } else if (opts.issued) pickList = null;
    var picker = pickList && !opts.disabled ? '<details class="line-units"' + (units.length ? " open" : "") + '><summary>' + (opts.issued ? "Exemplaren (vink aan wat de lener heeft of krijgt)" : "Specifiek exemplaar kiezen") + (units.length ? " (" + units.length + ")" : "") + '</summary><div class="unit-picker new-units">' + pickList.map(function (u) {
      var isOwn = own.indexOf(u.code) >= 0;
      var isBusy = busy.indexOf(u.code) >= 0 && !isOwn, on = units.indexOf(u.code) >= 0;
      var tag = (opts.issued && isOwn ? ' <em class="own">nu bij lener</em>' : "") + (u.broken ? ' <em>' + esc(STATUS_LABEL[u.status] || "niet inzetbaar") + '</em>' : "") + (isBusy ? ' <em>bezet</em>' : "");
      return '<label class="unit-option' + (isBusy ? " busy" : "") + '"><input type="checkbox" name="lu" value="' + esc(u.code) + '"' + (on ? " checked" : "") + (isBusy && !on ? " disabled" : "") + '> <span><b>' + esc(u.code) + '</b>' + tag + '<small>' + esc(u.apps || (u.broken ? "Alleen terugzetten als het toch mee blijft" : "Geen extra apps of licenties")) + '</small></span></label>';
    }).join("") + '</div></details>' : "";
    return '<div class="line-row" data-line="' + index + '"><label>Product <select name="lp"' + dis + '>' + options + '</select></label>' +
      '<label class="line-qty">Aantal <input name="lq" type="number" min="1" max="20" value="' + esc(units.length || line.quantity || 1) + '"' + (units.length ? " disabled" : dis) + '></label>' +
      (opts.disabled ? "" : '<button type="button" class="link-button remove-line" data-line-remove="' + index + '"' + (opts.count < 2 ? " hidden" : "") + '>Verwijderen</button>') +
      '<div class="line-extra">' + tablet + picker + '</div></div>';
  }
  function linesHtml(lines, opts) {
    opts.count = lines.length;
    return lines.map(function (l, i) { return lineRowHtml(l, i, opts); }).join("") + (opts.disabled ? "" : '<button type="button" class="secondary-button line-add" data-line-add>+ Product toevoegen</button>');
  }
  function readLines(box) {
    return Array.prototype.map.call(box.querySelectorAll("[data-line]"), function (row) {
      var units = Array.prototype.map.call(row.querySelectorAll("input[name=lu]:checked"), function (i) { return i.value; });
      var t = row.querySelector("input[name=lt]");
      return {product_id: row.querySelector("select[name=lp]").value, quantity: units.length || Number(row.querySelector("input[name=lq]").value) || 1, tablet: t ? t.checked : false, units: units};
    });
  }
  function lineItems(box) {
    var lines = readLines(box), seen = {};
    for (var i = 0; i < lines.length; i++) {
      if (seen[lines[i].product_id]) throw new Error("Elk product mag maar één keer voorkomen. Pas liever het aantal aan.");
      seen[lines[i].product_id] = true;
    }
    return lines.map(function (l) {
      var item = {product_id: l.product_id, quantity: l.quantity, tablet: productMode(l.product_id) === "optional" && l.tablet};
      if (l.units.length) item.units = l.units;
      return item;
    });
  }
  // Eén keer per container: wijzigingen in de regels opnieuw tekenen (bijv. ander product = andere iPad-keuze).
  function bindLineEditor(root, optsFor) {
    function redraw(box, lines) { box.innerHTML = linesHtml(lines, optsFor(box)); }
    root.addEventListener("change", function (event) {
      var box = event.target.closest("[data-lines]"); if (!box) return;
      var row = event.target.closest("[data-line]"), lines = readLines(box);
      if (event.target.name === "lp") { var l = lines[Number(row.dataset.line)]; l.units = []; l.tablet = productMode(l.product_id) === "optional"; redraw(box, lines); }
      if (event.target.name === "lu") redraw(box, lines);
    });
    root.addEventListener("click", function (event) {
      var box = event.target.closest("[data-lines]"); if (!box) return;
      var lines = readLines(box);
      if (event.target.closest("[data-line-add]")) {
        var used = lines.map(function (l) { return l.product_id; });
        var next = staffProducts().find(function (p) { return used.indexOf(p.id) < 0; });
        if (!next) return staffToast("Alle producten staan al in deze reservering.", true);
        if (lines.length >= 10) return staffToast("Maximaal 10 producten per reservering.", true);
        lines.push({product_id: next.id, quantity: 1, tablet: next.tablet_mode === "optional", units: []});
        redraw(box, lines);
      }
      var rm = event.target.closest("[data-line-remove]");
      if (rm && lines.length > 1) { lines.splice(Number(rm.dataset.lineRemove), 1); redraw(box, lines); }
    });
  }
  var editBusy = {}, editInitial = {};
  async function loadEditBusy(req) {
    editBusy = {};
    try {
      // Meegegeven: alleen vanaf nu telt of een exemplaar vrij is.
      var from = req.status === "issued" ? new Date(Math.max(Date.now(), new Date(req.start).getTime())) : new Date(req.start);
      var to = new Date(Math.max(new Date(req.end).getTime(), from.getTime() + 60000));
      var data = await api("/api/availability?start=" + encodeURIComponent(from.toISOString()) + "&end=" + encodeURIComponent(to.toISOString()));
      Object.keys(data.availability || {}).forEach(function (id) { editBusy[id] = data.availability[id].busy || []; });
    } catch (error) { editBusy = {}; }
    var box = document.querySelector('[data-edit-form="' + req.id + '"] [data-lines]');
    if (box) box.innerHTML = linesHtml(readLines(box), editOpts(req));
  }
  function editOpts(req) {
    return {busy: editBusy, issued: req.status === "issued", ownUnits: req.units, own: req.units.map(function (u) { return u.code; })};
  }
  // Workshopvelden: plek (iXperium of extern met adres) en collega. Gebruikt bij inplannen, kopiëren en wijzigen.
  function workshopFieldsHtml(w) {
    w = w || {};
    var where = w.workshop_location || "";
    var radio = function (value, label) { return '<label class="radio-choice"><input type="radio" name="wloc" value="' + value + '"' + (where === value ? " checked" : "") + ' required> ' + label + '</label>'; };
    return '<fieldset class="span-2 workshop-where"><legend>Waar is de workshop?</legend>' + radio("ixperium", "In het iXperium Sport en Bewegen") + radio("extern", "Extern") +
      '<label class="workshop-place' + (where === "extern" ? "" : " hidden") + '">Locatie <small>(optioneel)</small><input name="wplace" maxlength="200" value="' + esc(w.workshop_place || "") + '" placeholder="Bijv. OBS De Klimop, Arnhem" autocomplete="off"></label>' +
      '<p class="quiet line-note">In het iXperium: geen klaarleggen of meegeven, alleen afronden na de workshop. Extern: klaarleggen en meegeven zoals bij een lening en de werklijst laat zien dat er vervoer nodig is.</p></fieldset>' +
      '<label>Naam collega <small>(optioneel)</small><input name="cname" maxlength="120" value="' + esc(w.contact_name || "") + '" autocomplete="off"></label>' +
      '<label>E-mail collega <small>(optioneel)</small><input name="cemail" type="email" maxlength="200" value="' + esc(w.contact_email || "") + '" placeholder="naam@han.nl" autocomplete="off"></label>';
  }
  function workshopPayload(form, payload) {
    var where = form.querySelector("input[name=wloc]:checked");
    payload.workshop_location = where ? where.value : "";
    payload.workshop_place = payload.workshop_location === "extern" ? form.elements.wplace.value : "";
    payload.contact_name = form.elements.cname.value;
    payload.contact_email = form.elements.cemail.value;
    return payload;
  }
  function bindWorkshopFields(root) {
    root.addEventListener("change", function (event) {
      if (event.target.name !== "wloc") return;
      var place = event.target.closest("form").querySelector(".workshop-place");
      if (place) place.classList.toggle("hidden", event.target.value !== "extern");
    });
  }
  function editForm(req) {
    var issued = req.status === "issued";
    var lines = req.items.map(function (i) {
      // Meegegeven: de exemplaren die de lener nu heeft staan aangevinkt. Wisselen = de ene uit, de andere aan.
      var units = issued && i.product_id !== "ix-ipad" ? req.units.filter(function (u) { return u.product_id === i.product_id; }).map(function (u) { return u.code; }) : (i.units || []);
      return {product_id: i.product_id, name: i.name, quantity: i.quantity, tablet: i.optional, units: units};
    });
    return '<form class="edit-form" data-edit-form="' + esc(req.id) + '">' +
      (issued ? '<p class="quiet span-2">Deze reservering is al meegegeven. Het ophaalmoment ligt vast. Je kunt producten, aantallen en exemplaren aanpassen (bijv. een exemplaar wisselen) en het inlevermoment. Exemplaren die je uitvinkt komen direct weer vrij; zet een kapot exemplaar daarna in Voorraad op niet inzetbaar.</p>' : "") +
      (req.kind === "workshop" ? workshopFieldsHtml(req) : "") +
      '<div class="line-editor span-2" data-lines>' + linesHtml(lines, editOpts(req)) + '</div>' +
      '<label>Ophalen <input name="start" type="datetime-local" value="' + esc(amsInput(req.start)) + '" ' + (issued ? "disabled" : "") + '></label>' +
      '<label>Inleveren <input name="end" type="datetime-local" value="' + esc(amsInput(req.end)) + '"></label>' +
      '<div class="edit-buttons"><button type="submit" class="primary-button">Wijziging opslaan</button><button type="button" class="secondary-button" data-edit-cancel>Annuleren</button></div></form>';
  }
  function mailPanel() {
    return '<form class="edit-form mail-form" data-mail-form="' + esc(mailDraft.id) + '"><p class="mail-intro"><strong>Wijziging opgeslagen.</strong> Wil je de lener een mail sturen? Je kunt de tekst nog aanpassen.</p>' +
      '<label>Onderwerp <input name="subject" value="' + esc(mailDraft.subject) + '"></label>' +
      '<label>Bericht <textarea name="body" rows="11">' + esc(mailDraft.body) + '</textarea></label>' +
      '<div class="edit-buttons"><button type="submit" class="primary-button">Mail versturen</button><button type="button" class="secondary-button" data-mail-skip>Geen mail sturen</button></div></form>';
  }
  // Beheer plaatst zelf een reservering voor een lener (live of per mail gevraagd).
  function newBookingForm(workshop, wpreset) {
    var products = staffProducts();
    var day = nextWorkday(todayKey());
    var first = products[0] || {};
    return '<form id="new-booking-form" class="edit-form new-booking" data-kind="' + (workshop ? "workshop" : "loan") + '">' +
      (workshop
        ? '<h3>Workshop inplannen</h3><p class="quiet">Zet het materiaal voor een eigen workshop vast. De workshop komt in de werklijst te staan. Er gaan geen mails uit.</p>' +
          '<label class="span-2">Naam workshop <input name="name" required maxlength="120" placeholder="Bijv. Workshop VR in de gymles" autocomplete="off"></label>' +
          '<label class="span-2">Doelgroep of opleiding <small>(optioneel)</small><input name="purpose" maxlength="200" placeholder="Bijv. ALO jaar 1, docenten basisonderwijs" autocomplete="off"></label>' +
          workshopFieldsHtml(wpreset)
        : '<h3>Reservering plaatsen voor een lener</h3><p class="quiet">De lener hoeft niets te bevestigen. De reservering komt direct bij Klaarleggen en werkt verder hetzelfde als een eigen aanvraag. Je kunt meerdere producten in één reservering zetten.</p>' +
          '<label>Naam lener <input name="name" required maxlength="120" autocomplete="off"></label>' +
          '<label>HAN-e-mailadres <input name="email" type="email" required placeholder="naam@han.nl of @student.han.nl" autocomplete="off"></label>' +
          '<label class="span-2">Opleiding of doel <small>(optioneel)</small><input name="purpose" maxlength="200" placeholder="Bijv. ALO jaar 2, minor, open dag" autocomplete="off"></label>') +
      '<label>Ophalen <input name="start" type="datetime-local" value="' + esc(day) + 'T10:00"></label>' +
      '<label>Inleveren <input name="end" type="datetime-local" value="' + esc(nextWorkday(day)) + 'T10:00"></label>' +
      '<p class="quiet span-2 line-note">Is het materiaal al mee? Kies dan het ophaalmoment in het verleden. Het wordt dan direct vastgelegd als meegegeven.</p>' +
      '<div class="line-editor span-2" data-lines>' + linesHtml([{product_id: first.id, quantity: 1, tablet: first.tablet_mode === "optional", units: []}], {busy: newBusy, own: []}) + '</div>' +
      (workshop ? "" : '<label class="tablet-edit span-2"><input name="mail" type="checkbox" checked> Bevestigingsmail met persoonlijke link naar de lener sturen</label>') +
      '<div class="edit-buttons"><button type="submit" class="primary-button">' + (workshop ? "Workshop inplannen" : "Reservering plaatsen") + '</button><button type="button" class="secondary-button" data-new-cancel>Annuleren</button></div></form>';
  }
  // Bezette exemplaren in de gekozen periode (voor de exemplaarkeuze); bezet = uitgegrijsd.
  var newBusy = {};
  async function loadNewBusy(form) {
    var start = form.elements.start.value, end = form.elements.end.value;
    newBusy = {};
    if (start && end && end > start) {
      try {
        var data = await api("/api/availability?start=" + encodeURIComponent(new Date(start).toISOString()) + "&end=" + encodeURIComponent(new Date(end).toISOString()));
        Object.keys(data.availability || {}).forEach(function (id) { newBusy[id] = data.availability[id].busy || []; });
      } catch (error) { newBusy = {}; }
    }
    var box = form.querySelector("[data-lines]");
    box.innerHTML = linesHtml(readLines(box), {busy: newBusy, own: []});
  }
  // Workshop kopiëren: zelfde naam, doelgroep, materialen, tijden en duur, op de eerstvolgende werkdag. Moment daarna zelf aanpassen.
  function copyWorkshop(src) {
    var box = el("staff-new"); box.classList.add("hidden"); box.innerHTML = "";
    var dur = new Date(src.end).getTime() - new Date(src.start).getTime();
    var start = nextWorkday(todayKey()) + "T" + amsInput(src.start).slice(11, 16);
    var endDate = new Date(new Date(start).getTime() + dur);
    var pad = function (n) { return String(n).padStart(2, "0"); };
    var end = endDate.getFullYear() + "-" + pad(endDate.getMonth() + 1) + "-" + pad(endDate.getDate()) + "T" + pad(endDate.getHours()) + ":" + pad(endDate.getMinutes());
    openNewBooking(true, {name: src.name, purpose: src.purpose || "", start: start, end: end,
      workshop: {workshop_location: src.workshop_location, workshop_place: src.workshop_place, contact_name: src.contact_name, contact_email: src.contact_email},
      lines: src.items.map(function (i) { return {product_id: i.product_id, name: i.name, quantity: i.quantity, tablet: i.optional, units: []}; })});
    el("staff-new").scrollIntoView({behavior: "smooth", block: "start"});
    staffToast("Kopie van " + src.name + " staat klaar. Kies het nieuwe moment en klik op Workshop inplannen.");
  }
  function openNewBooking(workshop, preset) {
    var box = el("staff-new"), kind = workshop ? "workshop" : "loan";
    if (!box.classList.contains("hidden")) { var same = box.dataset.kind === kind; box.classList.add("hidden"); box.innerHTML = ""; if (same) return; }
    box.dataset.kind = kind;
    box.innerHTML = newBookingForm(workshop, preset && preset.workshop);
    if (preset) {
      var pf = el("new-booking-form");
      pf.elements.name.value = preset.name; pf.elements.purpose.value = preset.purpose;
      pf.elements.start.value = preset.start; pf.elements.end.value = preset.end;
      pf.querySelector("[data-lines]").innerHTML = linesHtml(preset.lines, {busy: newBusy, own: []});
      var h = pf.querySelector("h3"); if (h) h.textContent = "Workshop kopiëren";
    }
    box.classList.remove("hidden");
    var form = el("new-booking-form");
    form.elements.start.addEventListener("change", function () { loadNewBusy(form); });
    form.elements.end.addEventListener("change", function () { loadNewBusy(form); });
    loadNewBusy(form);
    form.querySelector("[data-new-cancel]").addEventListener("click", function () { box.classList.add("hidden"); box.innerHTML = ""; });
    form.addEventListener("submit", function (event) { event.preventDefault(); submitNewBooking(form); });
    form.elements.name.focus();
  }
  async function submitNewBooking(form) {
    var start = form.elements.start.value, end = form.elements.end.value;
    if (!start || !end || end <= start) return staffToast("Kies een inlevermoment na het ophaalmoment.", true);
    if ((!isOpen(start) || !isOpen(end)) && !window.confirm("Dit moment valt buiten de openingstijden of in een sluitingsperiode. Toch plaatsen?")) return;
    var button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      var items = lineItems(form.querySelector("[data-lines]"));
      var workshop = form.dataset.kind === "workshop";
      var payload = {action: "create", kind: workshop ? "workshop" : "loan", name: form.elements.name.value, email: workshop ? "" : form.elements.email.value,
        items: items,
        start: new Date(start).toISOString(), end: new Date(end).toISOString(), mail: workshop ? false : form.elements.mail.checked, purpose: form.elements.purpose.value};
      if (workshop) workshopPayload(form, payload);
      var result = await post("/api/staff/request-action", payload);
      el("staff-new").classList.add("hidden"); el("staff-new").innerHTML = "";
      staffToast((result.kind === "workshop" ? "Workshop " : "Reservering ") + result.id + (result.status === "issued" ? " vastgelegd als meegegeven" : (result.kind === "workshop" ? " ingepland" : " geplaatst")) + " (" + result.what + ")." + (result.mailed ? " De lener heeft een bevestigingsmail gekregen." : ""));
      staffData = await api("/api/staff/requests");
      rerenderStaff();
    } catch (error) { staffToast(error.message, true); button.disabled = false; }
  }
  // Sluitingsdagen (vakantie, studiedag): beheer zet periodes dicht voor ophalen en inleveren.
  function closureLabel(c) {
    var s = new Date(c.start), e = new Date(c.end);
    var whole = amsInput(c.start).slice(11) === "00:00" && amsInput(c.end).slice(11) === "00:00";
    var fmt = {weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam"};
    if (whole) {
      var last = new Date(e.getTime() - 3600000);
      var a = s.toLocaleDateString("nl-NL", fmt), b = last.toLocaleDateString("nl-NL", fmt);
      return a === b ? a + " (hele dag)" : a + " t/m " + b + " (hele dagen)";
    }
    var t = {weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam"};
    return s.toLocaleString("nl-NL", t) + " tot " + e.toLocaleString("nl-NL", t);
  }
  function renderClosures() {
    var list = (staffData && staffData.closures) || [];
    var conflicts = ((staffData && staffData.requests) || []).filter(function (r) { return r.closure_issue && !r.closure_issue.acked; }).length;
    var today = todayKey();
    el("closure-list").innerHTML = (conflicts ? '<p class="closure-warning">' + conflicts + ' reservering' + (conflicts > 1 ? "en vallen" : " valt") + ' in een sluitingsperiode. Zie de werklijst.</p>' : "") +
      (list.length ? list.map(function (c) { return '<div class="unit-card"><div><strong>' + esc(closureLabel(c)) + '</strong><small>' + esc(c.reason || "Geen reden opgegeven") + '</small></div><button type="button" class="secondary-button" data-closure-delete="' + esc(c.id) + '">Verwijderen</button></div>'; }).join("") : '<p class="quiet">Er zijn geen sluitingsdagen gepland. Het weekend en buiten 9.00-17.00 uur is de balie altijd dicht.</p>');
    var form = el("closure-form");
    if (!form.dataset.ready) {
      form.elements.from.value = today; form.elements.to.value = today;
      form.dataset.ready = "1";
    }
  }
  async function submitClosure(form) {
    var whole = form.elements.whole.checked;
    var from = form.elements.from.value, to = form.elements.to.value || from;
    if (!from) return staffToast("Kies een datum.", true);
    var start, end;
    if (whole) {
      start = new Date(from + "T00:00:00");
      end = new Date(to + "T00:00:00"); end.setDate(end.getDate() + 1);
    } else {
      start = new Date(from + "T" + (form.elements.fromTime.value || "09:00") + ":00");
      end = new Date(to + "T" + (form.elements.toTime.value || "17:00") + ":00");
    }
    if (!(end > start)) return staffToast("Het einde moet na het begin liggen.", true);
    var button = form.querySelector("button[type=submit]"); button.disabled = true;
    try {
      await post("/api/staff/request-action", {action: "closure_add", start: start.toISOString(), end: end.toISOString(), reason: form.elements.reason.value});
      form.elements.reason.value = "";
      staffData = await api("/api/staff/requests");
      renderClosures(); rerenderStaff();
      var hits = (staffData.requests || []).filter(function (r) { return r.closure_issue && !r.closure_issue.acked; }).length;
      staffToast("Sluiting opgeslagen. Ophalen en inleveren is dan niet mogelijk." + (hits ? " Let op: " + hits + " reservering(en) vallen erin, zie de werklijst." : ""), !!hits);
    } catch (error) { staffToast(error.message, true); }
    button.disabled = false;
  }
  async function deleteClosure(id) {
    if (!window.confirm("Deze sluiting verwijderen? Ophalen en inleveren kan dan weer.")) return;
    try {
      await post("/api/staff/request-action", {action: "closure_delete", closure_id: id});
      staffData = await api("/api/staff/requests");
      renderClosures(); rerenderStaff();
      staffToast("Sluiting verwijderd.");
    } catch (error) { staffToast(error.message, true); }
  }
  // Rapportage voor jaarverantwoording.
  var reportData = null;
  function reportRange(kind) {
    var now = new Date(), y = now.getFullYear(), schoolStart = now.getMonth() >= 8 ? y : y - 1;
    if (kind === "year") return [y + "-01-01", todayKey()];
    if (kind === "lastyear") return [(y - 1) + "-01-01", (y - 1) + "-12-31"];
    if (kind === "school") return [schoolStart + "-09-01", todayKey()];
    return [(schoolStart - 1) + "-09-01", schoolStart + "-08-31"];
  }
  function pct(a, b) { return b ? Math.round(100 * a / b) + "%" : "–"; }
  function nl(n) { return String(n).replace(".", ","); }
  function reportTable(head, rows) {
    return '<div class="report-table-wrap"><table class="report-table"><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join("") + '</tr></thead><tbody>' +
      (rows.length ? rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join("") + '</tr>'; }).join("") : '<tr><td colspan="' + head.length + '" class="quiet">Geen gegevens</td></tr>') + '</tbody></table></div>';
  }
  function renderReport(d) {
    var t = d.totals, q = d.quality, b = d.borrowers, x = d.extras, m = d.demand;
    var monthName = function (k) { var p = k.split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, 15).toLocaleDateString("nl-NL", {month: "long", year: "numeric"}); };
    var max = Math.max.apply(null, d.months.map(function (r) { return r.loans; }).concat([1]));
    el("report-output").innerHTML =
      '<div class="report-actions"><strong>' + esc(dateNl(d.from)) + ' t/m ' + esc(dateNl(d.to)) + '</strong><button type="button" id="report-csv" class="secondary-button"' + (d.rows.length ? "" : " disabled") + '>Download Excel (CSV)</button></div>' +
      '<div class="staff-stats report-stats">' +
        stat(t.loans, "Voltooide uitleningen") + stat(t.units, "Uitgeleende exemplaren") + stat(b.medewerker + b.student + b.overig, "Unieke leners") + stat(nl(t.loan_days), "Uitleendagen (gem. " + nl(t.avg_days) + " per uitlening)") +
      '</div>' +
      '<h3>Per product</h3>' + reportTable(["Product", "Categorie", "Uitleningen", "Exemplaren", "Exemplaar-dagen", "Bezetting"], d.products.map(function (p) { return [p.name, p.category, p.loans, p.units, nl(p.unit_days), p.occupancy === null ? "–" : nl(p.occupancy) + "%"]; })) +
      '<p class="quiet">Bezetting = exemplaar-dagen uitgeleend gedeeld door (aantal exemplaren × dagen in de periode).</p>' +
      '<h3>Per categorie</h3>' + reportTable(["Categorie", "Uitleningen", "Exemplaren", "Exemplaar-dagen"], d.categories.map(function (c) { return [c.name, c.loans, c.units, nl(c.unit_days)]; })) +
      '<h3>Leners</h3>' + reportTable(["Medewerkers (@han.nl)", "Studenten (@student.han.nl)", "Overig", "Terugkerende leners"], [[b.medewerker, b.student, b.overig, b.returning]]) +
      '<h3>Opleiding of doel</h3>' + (d.purposes.length ? reportTable(["Opleiding of doel", "Uitleningen"], d.purposes.map(function (p) { return [p.label, p.count]; })) : '<p class="quiet">Nog niet ingevuld bij uitleningen in deze periode (het veld bestaat sinds 11 december 2026).</p>') +
      '<h3>Verloop per maand</h3><div class="report-bars">' + (d.months.length ? d.months.map(function (r) { return '<div class="report-bar"><span>' + esc(monthName(r.month)) + '</span><i style="width:' + Math.max(4, Math.round(100 * r.loans / max)) + '%"></i><b>' + r.loans + '</b></div>'; }).join("") : '<p class="quiet">Geen uitleningen.</p>') + '</div>' +
      '<h3>Kwaliteit</h3>' + reportTable(["Op tijd ingeleverd", "Te laat", "Gem. dagen te laat", "Inname met opmerking"], [[q.on_time + " (" + pct(q.on_time, q.on_time + q.late) + ")", q.late, nl(q.avg_days_late), q.notes.length]]) +
      (q.notes.length ? reportTable(["Reservering", "Product", "Ingeleverd", "Opmerking bij inname"], q.notes.map(function (n) { return [n.code, n.product, dateNl(n.date), n.note]; })) : "") +
      '<h3>Vraag tegenover aanbod</h3>' + reportTable(["Geannuleerd door lener", "Geannuleerd door iXperium", "Niet meer beschikbaar bij bevestigen"], [[m.cancelled, m.rejected, m.unavailable]]) +
      '<h3>Overig</h3>' + reportTable(["Met iPad/tablet", "Zelf aangevraagd", "Geplaatst door beheer"], [[x.with_tablet + " (" + pct(x.with_tablet, t.loans) + ")", x.by_borrower, x.by_staff]]);
    el("report-csv") && el("report-csv").addEventListener("click", downloadReport);
  }
  function stat(value, label) { return '<div class="stat"><strong>' + esc(value) + '</strong><span>' + esc(label) + '</span></div>'; }
  function dateNl(v) { return v ? new Date(v.length === 10 ? v + "T12:00:00" : v).toLocaleDateString("nl-NL", {day: "numeric", month: "long", year: "numeric"}) : ""; }
  function dateTimeNl(v) { return v ? new Date(v).toLocaleString("nl-NL", {timeZone: "Europe/Amsterdam", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"}) : ""; }
  function downloadReport() {
    if (!reportData) return;
    var head = ["Reservering", "Naam", "E-mail", "Type lener", "Opleiding of doel", "Product", "Categorie", "Aantal", "Exemplaren", "Tablet", "Opgehaald", "Ingeleverd", "Gepland inleveren", "Dagen", "Op tijd", "Dagen te laat", "Opmerking inname", "Geplaatst door"];
    var cell = function (v) { v = v === null || v === undefined ? "" : String(v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var lines = [head.join(";")].concat(reportData.rows.map(function (r) {
      return [r.code, r.name, r.email, r.type, r.purpose, r.product, r.category, r.quantity, r.units, r.tablet, dateTimeNl(r.picked_up), dateTimeNl(r.returned), dateTimeNl(r.planned_return), nl(r.days), r.on_time ? "ja" : "nee", nl(r.days_late), r.note, r.placed_by].map(cell).join(";");
    }));
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], {type: "text/csv;charset=utf-8"});
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "uitleenrapportage-" + reportData.from + "-tm-" + reportData.to + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
  }
  async function loadReport(form) {
    var from = form.elements.from.value, to = form.elements.to.value;
    if (!from || !to || to < from) return staffToast("Kies een geldige periode.", true);
    el("report-output").innerHTML = '<p class="quiet">Overzicht laden…</p>';
    try {
      var data = await api("/api/staff/requests?view=report&from=" + from + "&to=" + to);
      if (data.error) throw new Error(data.error);
      reportData = data; renderReport(data);
    } catch (error) { el("report-output").innerHTML = '<p class="quiet">' + esc(error.message) + '</p>'; }
  }
  // Overzicht: kalender met per regel een week (ma t/m zo). Reserveringen over meerdere dagen worden lintjes.
  var ovWeeks = 4, ovOffset = 0, ovData = null, ovLoading = false;
  try { var savedWeeks = Number(window.localStorage.getItem("ixperium-overzicht-weken")); if ([1, 2, 4].indexOf(savedWeeks) !== -1) ovWeeks = savedWeeks; } catch (e) { /* geen opslag */ }
  function addDays(day, n) { var d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return dateInput(d).slice(0, 10); }
  function daysBetween(a, b) { return Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000); }
  function mondayOf(day) { var wd = new Date(day + "T12:00:00").getDay(); return addDays(day, -((wd + 6) % 7)); }
  function ovStart() { return addDays(mondayOf(todayKey()), 7 * ovOffset); }
  var OV_STATUS = {pending: "Wacht op bevestiging", confirmed: "Bevestigd, nog klaarleggen", prepared: "Klaargelegd", issued: "Meegegeven", late: "Te laat", returned: "Afgerond"};
  function ovState(r) { return r.overdue ? "late" : (r.status === "confirmed" && r.prepared ? "prepared" : r.status); }
  async function loadOverview(quiet) {
    if (!staffReady || ovLoading) return;
    var from = ovStart(), to = addDays(from, 7 * ovWeeks - 1);
    if (!quiet || !ovData) renderOverviewHead(from, to);
    ovLoading = true;
    try {
      var data = await api("/api/staff/requests?view=overview&from=" + from + "&to=" + to);
      if (data.from === ovStart() && data.to === to) { ovData = data; if (data.closures) CLOSURES = data.closures; renderOverview(); }
    } catch (error) { if (!quiet) el("ov-calendar").innerHTML = '<p class="quiet">' + esc(error.message) + '</p>'; }
    finally { ovLoading = false; }
    // Intussen een andere week of weergave gekozen? Dan die alsnog laden.
    if (from !== ovStart() || to !== addDays(ovStart(), 7 * ovWeeks - 1)) loadOverview(false);
  }
  function renderOverviewHead(from, to) {
    var f = function (day, year) { return new Date(day + "T12:00:00").toLocaleDateString("nl-NL", year ? {day: "numeric", month: "short", year: "numeric"} : {day: "numeric", month: "short"}); };
    el("ov-range").textContent = f(from, from.slice(0, 4) !== to.slice(0, 4)) + " t/m " + f(to, true);
    document.querySelectorAll("[data-ov-weeks]").forEach(function (b) { b.classList.toggle("active", Number(b.dataset.ovWeeks) === ovWeeks); });
  }
  function renderOverview() {
    var from = ovData.from, today = todayKey(), maxLanes = ovWeeks === 4 ? 3 : (ovWeeks === 2 ? 5 : 99);
    renderOverviewHead(from, ovData.to);
    var spans = ovData.requests.map(function (r) {
      var s = amsParts(r.start).day, e = amsParts(r.end).day;
      if (r.overdue && e < today) e = today;
      return {r: r, s: s, e: e < s ? s : e};
    });
    var html = '<div class="ov-dow">' + ["ma", "di", "wo", "do", "vr", "za", "zo"].map(function (d) { return '<span>' + d + '</span>'; }).join("") + '</div>';
    for (var w = 0; w < ovWeeks; w++) {
      var wStart = addDays(from, 7 * w), wEnd = addDays(wStart, 6);
      var segs = spans.filter(function (x) { return x.s <= wEnd && x.e >= wStart; }).map(function (x) {
        return {x: x, c0: Math.max(0, daysBetween(wStart, x.s)), c1: Math.min(6, daysBetween(wStart, x.e))};
      }).sort(function (a, b) { return a.c0 - b.c0 || (b.c1 - b.c0) - (a.c1 - a.c0) || new Date(a.x.r.start) - new Date(b.x.r.start); });
      var lanes = [], hidden = [0, 0, 0, 0, 0, 0, 0], ribbons = "";
      segs.forEach(function (sg) {
        var lane = 0;
        while (lanes[lane] && lanes[lane].some(function (o) { return o.c0 <= sg.c1 && o.c1 >= sg.c0; })) lane++;
        (lanes[lane] = lanes[lane] || []).push(sg);
        if (lane >= maxLanes) { for (var c = sg.c0; c <= sg.c1; c++) hidden[c]++; return; }
        ribbons += ovRibbon(sg, lane, wStart, wEnd);
      });
      var shown = Math.min(lanes.length, maxLanes), cells = "", more = "";
      for (var d = 0; d < 7; d++) {
        var day = addDays(wStart, d), closed = dayClosure(day), cls = ["ov-day"];
        if (day === today) cls.push("today");
        if (day < today) cls.push("past");
        if (d > 4) cls.push("weekend");
        if (closed) cls.push(closed.full ? "closed" : "part-closed");
        var label = new Date(day + "T12:00:00").toLocaleDateString("nl-NL", day.slice(8) === "01" || (w === 0 && d === 0) ? {day: "numeric", month: "short"} : {day: "numeric"});
        cells += '<div class="' + cls.join(" ") + '" style="grid-column:' + (d + 1) + '"' + (closed ? ' title="' + esc((closed.full ? "Gesloten" : "Deels gesloten") + (closed.reason ? ": " + closed.reason : "")) + '"' : "") + '></div>' +
          '<span class="ov-date' + (day === today ? " today" : "") + '" style="grid-column:' + (d + 1) + '">' + esc(label) + (day === today ? " · vandaag" : "") + (closed && closed.full ? ' <small>dicht</small>' : "") + '</span>';
        if (hidden[d]) more += '<button type="button" class="ov-more" data-ov-week="' + wStart + '" style="grid-column:' + (d + 1) + ';grid-row:' + (shown + 2) + '">+' + hidden[d] + ' meer</button>';
      }
      var rows = shown + (more ? 1 : 0);
      html += '<div class="ov-week" style="grid-template-rows:auto repeat(' + Math.max(rows, ovWeeks === 1 ? 4 : 2) + ',minmax(1.7rem,auto)) 1fr">' + cells + ribbons + more + '</div>';
    }
    el("ov-calendar").innerHTML = html;
    el("ov-calendar").classList.toggle("ov-tall", ovWeeks === 1);
  }
  function ovRibbon(sg, lane, wStart, wEnd) {
    var r = sg.x.r, state = ovState(r), cls = ["ov-ribbon", "st-" + state];
    if (r.kind === "workshop" && state !== "returned") cls.push("st-workshop");
    var ext = external(r) && state !== "returned";
    if (ext) cls.push("ov-extern");
    var contL = sg.x.s < wStart, contR = sg.x.e > wEnd;
    if (contL) cls.push("cont-left");
    if (contR) cls.push("cont-right");
    var count = r.items.reduce(function (n, i) { return n + i.quantity; }, 0);
    var what = r.items.length === 1 ? r.items[0].quantity + "× " + r.items[0].name : count + " items";
    var time = contL ? "" : timeOnly(r.start) + " ";
    var tip = r.id + " · " + (r.kind === "workshop" ? "Workshop " : "") + r.name + "\n" + (inhouse(r) && state === "confirmed" ? "Workshop in het iXperium, na afloop afronden" : (OV_STATUS[state] || r.status)) + (ext ? "\n🚐 " + externalText(r) + ": denk aan vervoer" : "") + (r.contact_name ? "\nCollega: " + r.contact_name : "") + "\nOphalen: " + dayWord(r.start) + "\nInleveren: " + dayWord(r.end) + "\n" + r.items.map(function (i) { return i.quantity + "× " + i.name; }).join("\n");
    return '<button type="button" class="' + cls.join(" ") + '" data-ov-open="' + esc(r.id) + '" style="grid-column:' + (sg.c0 + 1) + ' / ' + (sg.c1 + 2) + ';grid-row:' + (lane + 2) + '" title="' + esc(tip) + '">' +
      (contL ? "‹ " : "") + (ext ? '<i class="ov-van" aria-label="Extern, vervoer regelen">🚐</i> ' : "") + '<b>' + esc(time) + esc(r.kind === "workshop" ? "Workshop " + r.name : r.name) + '</b> <span>' + esc(what) + '</span>' + (contR ? " ›" : "") + '</button>';
  }
  function openFromOverview(code) {
    showTab("requests");
    focusCode = code;
    if (staffData) renderStaffRequests(staffData);
  }
  // Rol van het ingelogde account: een stagiair ziet alleen het overzicht en de werklijst.
  var staffMe = null;
  function isAdmin() { return !staffMe || staffMe.role !== "stagiair"; }
  function applyRole(me) {
    if (!me) return;
    var changed = !staffMe || staffMe.role !== me.role;
    staffMe = me;
    document.querySelectorAll(".admin-tab").forEach(function (b) { b.classList.toggle("hidden", !isAdmin()); });
    el("staff-who").textContent = "Ingelogd als " + (me.name || me.email) + (me.role === "stagiair" ? " (stagiair: overzicht en werklijst)" : " (beheerder)");
    if (changed && !isAdmin()) showTab(currentTab === "requests" ? "requests" : "overview");
  }
  async function loadAccounts() {
    try {
      var data = await api("/api/staff/requests?view=accounts");
      el("account-list").innerHTML = data.accounts.map(function (a) {
        var self = a.email === data.me.email;
        return '<div class="unit-card account-card"><div><strong>' + esc(a.name || a.email) + (self ? ' <span class="quiet">(jij)</span>' : "") + '</strong><small>' + esc(a.email) + ' · ' + (a.active ? "wachtwoord ingesteld" : "uitgenodigd, nog geen wachtwoord") + '</small></div>' +
          '<div class="account-actions">' + (self ? '<span class="status-badge">' + (a.role === "stagiair" ? "Stagiair" : "Beheerder") + '</span>' :
          '<select data-account-role="' + esc(a.email) + '" aria-label="Rol"><option value="stagiair"' + (a.role === "stagiair" ? " selected" : "") + '>Stagiair</option><option value="beheerder"' + (a.role === "beheerder" ? " selected" : "") + '>Beheerder</option></select>' +
          '<button type="button" class="secondary-button" data-account-invite="' + esc(a.email) + '">' + (a.active ? "Herstellink sturen" : "Uitnodiging opnieuw") + '</button>' +
          '<button type="button" class="secondary-button" data-account-delete="' + esc(a.email) + '">Verwijderen</button>') + '</div></div>';
      }).join("");
    } catch (error) { el("account-list").innerHTML = '<p class="quiet">' + esc(error.message) + '</p>'; }
  }
  async function accountPost(payload, done) {
    try { await post("/api/staff/request-action", payload); staffToast(done); }
    catch (error) { staffToast(error.message, true); }
    loadAccounts();
  }
  function bindAccounts() {
    el("accounts-tab").addEventListener("click", function () { showTab("accounts"); loadAccounts(); });
    el("account-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      var f = event.target, button = f.querySelector("button[type=submit]");
      button.disabled = true;
      try {
        await post("/api/staff/request-action", {action: "account_add", name: f.elements.name.value, email: f.elements.email.value, role: f.elements.role.value});
        staffToast("Account aangemaakt. " + f.elements.email.value + " krijgt een mail om een wachtwoord te kiezen.");
        f.reset();
      } catch (error) { staffToast(error.message, true); }
      button.disabled = false;
      loadAccounts();
    });
    el("account-list").addEventListener("change", function (event) {
      var s = event.target.closest("[data-account-role]"); if (!s) return;
      accountPost({action: "account_update", email: s.dataset.accountRole, role: s.value}, "Rol gewijzigd. Die persoon moet opnieuw inloggen.");
    });
    el("account-list").addEventListener("click", function (event) {
      var inv = event.target.closest("[data-account-invite]"), del = event.target.closest("[data-account-delete]");
      if (inv) accountPost({action: "account_invite", email: inv.dataset.accountInvite}, "Mail verstuurd naar " + inv.dataset.accountInvite + ".");
      if (del && window.confirm("Account van " + del.dataset.accountDelete + " verwijderen? Die persoon kan dan niet meer inloggen.")) accountPost({action: "account_delete", email: del.dataset.accountDelete}, "Account verwijderd.");
    });
  }
  var currentTab = "overview";
  function showTab(name) {
    if (!isAdmin() && name !== "requests" && name !== "overview") name = "overview";
    currentTab = name;
    ["overview", "requests", "inventory", "closures", "report", "accounts"].forEach(function (t) {
      el(t + "-panel").classList.toggle("hidden", t !== name);
      el(t + "-tab").classList.toggle("active", t === name);
    });
  }
  function rerenderStaff() { if (staffData) renderStaffRequests(staffData); }
  async function submitEdit(form) {
    var id = form.dataset.editForm;
    var req = staffData.requests.find(function (r) { return r.id === id; });
    var start = form.elements.start.value, end = form.elements.end.value;
    if (!start || !end || end <= start) return staffToast("Kies een inlevermoment na het ophaalmoment.", true);
    var outside = (!form.elements.start.disabled && !isOpen(start)) || !isOpen(end);
    if (outside && !window.confirm("Dit moment valt buiten de openingstijden of in een sluitingsperiode. Toch opslaan?")) return;
    var button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      var payload = {id: id, action: "modify", start: new Date(start).toISOString(), end: new Date(end).toISOString()};
      payload.items = lineItems(form.querySelector("[data-lines]"));
      if (req && req.status === "issued") {
        // Meegegeven en niets aan de regels veranderd: alleen het inlevermoment doorgeven.
        if (editInitial[id] && JSON.stringify(payload.items) === editInitial[id]) delete payload.items;
      }
      if (req && req.kind === "workshop" && form.querySelector("input[name=wloc]:checked")) workshopPayload(form, payload);
      var result = await post("/api/staff/request-action", payload);
      editingId = "";
      mailDraft = result.draft ? {id: id, subject: result.draft.subject, body: result.draft.body} : null;
      if (!result.draft) staffToast("Wijziging opgeslagen.");
      if (result.units_changed && req && req.status === "confirmed") staffToast("Opgeslagen. Er zijn andere exemplaren gekozen, dus de reservering staat weer bij Klaarleggen.");
      if (result.swap) staffToast("Opgeslagen." + (result.swap.added.length ? " Meegeven: " + result.swap.added.join(", ") + "." : "") + (result.swap.returned.length ? " Terug en weer vrij: " + result.swap.returned.join(", ") + "." : ""));
      staffData = await api("/api/staff/requests");
      rerenderStaff();
    } catch (error) { staffToast(error.message, true); button.disabled = false; }
  }
  async function submitMail(form) {
    var button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await post("/api/staff/request-action", {id: form.dataset.mailForm, action: "mail", subject: form.elements.subject.value, body: form.elements.body.value});
      mailDraft = null;
      staffToast("Mail verstuurd.");
      rerenderStaff();
    } catch (error) { staffToast(error.message, true); button.disabled = false; }
  }
  function staffSection(id, title, hint, list, kind, empty) {
    return '<section class="work-section" id="' + id + '"><div class="work-head"><h2>' + esc(title) + ' <span class="work-count">' + list.length + '</span></h2><p class="quiet">' + esc(hint) + '</p></div>' + (list.length ? list.map(function (req) { return staffCard(req, kind); }).join("") : '<p class="quiet empty-note">' + esc(empty) + '</p>') + '</section>';
  }
  function renderStaffRequests(data) {
    staffData = data;
    if (data.closures) CLOSURES = data.closures;
    applyRole(data.me);
    var requests = data.requests || [];
    var today = todayKey(), horizon = nextWorkday(today);
    var byStart = function (a, b) { return new Date(a.start) - new Date(b.start); };
    var byEnd = function (a, b) { return new Date(a.end) - new Date(b.end); };
    var late = requests.filter(function (r) { return r.overdue; }).sort(byEnd);
    var closureList = requests.filter(function (r) { return r.closure_issue && !r.closure_issue.acked; }).sort(byStart);
    var hasIssue = function (r) { return r.unit_issue && !r.unit_issue.acked && (r.status === "confirmed" || r.status === "pending"); };
    var issues = requests.filter(hasIssue).sort(byStart);
    requests = requests.filter(function (r) { return !hasIssue(r) && !(r.closure_issue && !r.closure_issue.acked && r.status !== "issued"); });
    var inhouseList = requests.filter(function (r) { return r.status === "confirmed" && inhouse(r); }).sort(byStart);
    requests = requests.filter(function (r) { return !(r.status === "confirmed" && inhouse(r)); });
    var prepare = requests.filter(function (r) { return r.status === "confirmed" && !r.prepared; }).sort(byStart);
    var ready = requests.filter(function (r) { return r.status === "confirmed" && r.prepared; }).sort(byStart);
    var issued = requests.filter(function (r) { return r.status === "issued" && !r.overdue; }).sort(byEnd);
    var pending = requests.filter(function (r) { return r.status === "pending"; }).sort(byStart);
    var done = requests.filter(function (r) { return ["returned", "rejected", "cancelled", "unavailable"].indexOf(r.status) !== -1; });
    var urgent = prepare.filter(function (r) { return amsParts(r.start).day <= horizon; }).length;
    var pickupsToday = requests.filter(function (r) { return r.status === "confirmed" && amsParts(r.start).day === today; }).length;
    var returnsToday = requests.filter(function (r) { return r.status === "issued" && amsParts(r.end).day === today; }).length;
    var stat = function (n, label, jump, warn) { return '<button type="button" class="stat ' + (warn && n ? "warn" : "") + '" data-jump="' + jump + '"><strong>' + n + '</strong><span>' + label + '</span></button>'; };
    el("staff-stats").innerHTML = stat(prepare.length, "Klaarleggen" + (urgent ? " (" + urgent + " snel)" : ""), "work-prepare", urgent) + stat(pickupsToday, "Vandaag ophalen", "work-ready") + stat(returnsToday, "Vandaag inleveren", "work-issued") + (issues.length ? stat(issues.length, "Exemplaar niet inzetbaar", "work-issue", true) : stat(late.length, "Te laat", "work-late", true));
    var html = "";
    if (closureList.length) html += staffSection("work-closure", "Valt in sluitingsperiode", "Het ophaal- of inlevermoment valt in een periode dat de balie dicht is. Wijzig de reservering (en mail de lener) of laat het bewust staan.", closureList, "closure", "");
    if (issues.length) html += staffSection("work-issue", "Exemplaar niet inzetbaar", "Een gereserveerd exemplaar staat niet meer op inzetbaar (bijv. kapot). Kies een ander exemplaar, wijzig de reservering of laat het bewust staan als het op tijd hersteld is.", issues, "issue", "");
    if (late.length) html += staffSection("work-late", "Te laat", "Neem contact op met de lener. Klik op Innemen zodra de spullen terug zijn.", late, "late", "");
    if (pending.length) html += staffSection("work-pending", "Te beoordelen", "Aanvragen van vóór de nieuwe werkwijze.", pending, "pending", "");
    html += staffSection("work-prepare", "Klaarleggen", "Pak de genoemde exemplaren, controleer of alles compleet en opgeladen is en klik op Klaarleggen. De lener krijgt dan een mail dat het klaarligt.", prepare, "prepare", "Niets klaar te leggen.");
    html += staffSection("work-ready", "Klaar om op te halen", "Klik op Meegeven zodra de lener de spullen heeft opgehaald.", ready, "ready", "Er ligt niets klaar.");
    if (inhouseList.length) html += staffSection("work-inhouse", "Workshops in het iXperium", "Het materiaal blijft in huis, dus klaarleggen en meegeven zijn niet nodig. Klik na de workshop op Afronden; dan komt het materiaal weer vrij.", inhouseList, "inhouse", "");
    html += staffSection("work-issued", "Uitgeleend", "Klik op Innemen als de spullen terug zijn. Noteer eventuele schade of ontbrekende onderdelen.", issued, "issued", "Er is niets uitgeleend.");
    html += '<details class="work-section done-section"><summary>Afgerond (laatste ' + done.length + ')</summary>' + (done.length ? done.map(function (req) { return staffCard(req, "done"); }).join("") : '<p class="quiet">Nog niets afgerond.</p>') + '</details>';
    el("staff-requests").innerHTML = html;
    el("staff-updated").textContent = "Bijgewerkt om " + new Date().toLocaleTimeString("nl-NL", {hour: "2-digit", minute: "2-digit"});
    var todo = prepare.length + late.length + pending.length + issues.length + inhouseList.filter(function (r) { return new Date(r.end) < new Date(); }).length;
    document.title = (todo ? "(" + todo + ") " : "") + "Beheer · iXperium uitleen";
    focusRequest();
  }
  // Link uit de meldingsmail: /beheer#reservering=IX-… scrolt naar die reservering en licht hem op.
  var focusCode = "";
  function focusRequest() {
    if (!focusCode) return;
    var code = focusCode; focusCode = "";
    window.history.replaceState({}, "", "/beheer");
    var card = document.getElementById("req-" + code);
    if (!card) return staffToast("Reservering " + code + " staat niet (meer) in de werklijst. Afgeronde reserveringen staan er alleen in als ze bij de laatste 30 horen.", true);
    var box = card.closest("details"); if (box) box.open = true;
    card.classList.add("focus");
    card.scrollIntoView({behavior: "smooth", block: "center"});
    window.setTimeout(function () { card.classList.remove("focus"); }, 6000);
  }
  async function staffAction(id, action, button) {
    if (action === "copy") { var src = staffData.requests.find(function (r) { return r.id === id; }); if (src) copyWorkshop(src); return; }
    if (action === "edit") {
      editingId = id; mailDraft = null; editBusy = {}; rerenderStaff();
      var editReq = staffData.requests.find(function (r) { return r.id === id; });
      var editBox = document.querySelector('[data-edit-form="' + id + '"] [data-lines]');
      try { editInitial[id] = editBox ? JSON.stringify(lineItems(editBox)) : ""; } catch (e) { editInitial[id] = ""; }
      if (editReq) loadEditBusy(editReq);
      return;
    }
    var noteInput = document.querySelector('[data-note-for="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    var note = noteInput ? noteInput.value.trim() : "";
    var isWorkshop = !!(staffData && staffData.requests.some(function (r) { return r.id === id && r.kind === "workshop"; }));
    if (action === "reject" && !window.confirm(isWorkshop ? "Workshop " + id + " annuleren? Het materiaal komt weer vrij." : "Reservering " + id + " annuleren? De lener krijgt hiervan een mail" + (note ? " met de reden." : ".") )) return;
    if (action === "ack_closure" && !window.confirm("Reservering " + id + " laten staan, ook al valt hij in een sluitingsperiode? Zorg dan dat er iemand is.")) return;
    if (action === "ack_unit_issue" && !window.confirm("Reservering " + id + " laten staan met het niet-inzetbare exemplaar? Doe dit alleen als het op tijd hersteld is.")) return;
    if (action === "return" && !window.confirm("Bevestig dat " + id + " compleet is ingeleverd.")) return;
    if (action === "complete" && !window.confirm("Workshop " + id + " afronden? Het materiaal komt daarna weer vrij voor anderen.")) return;
    staffBusy = true;
    if (button) button.disabled = true;
    try {
      var placeInput = action === "prepare" ? document.querySelector('[data-location-for="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]') : null;
      var payload = {id: id, action: action, note: note};
      if (placeInput) payload.location = placeInput.value;
      var result = await post("/api/staff/request-action", payload);
      var labels = {approve: "Goedgekeurd", prepare: "Klaargelegd", unprepare: "Teruggezet naar klaarleggen", issue: "Meegegeven", "return": "Ingeleverd", complete: "Afgerond", reject: "Geannuleerd"};
      var actReq = staffData && staffData.requests.find(function (r) { return r.id === id; });
      if (actReq && actReq.kind === "workshop" && labels[action]) { staffToast(labels[action] + ": workshop " + id + "."); return; }
      if (action === "reassign") { staffToast(id + ": ander exemplaar gekozen. De reservering staat weer bij Klaarleggen."); return; }
      if (action === "ack_closure") { staffToast(id + ": laten staan ondanks de sluiting."); return; }
      if (action === "ack_unit_issue") { staffToast(id + ": laten staan. Zorg dat het exemplaar op tijd weer inzetbaar is."); return; }
      if (placeInput && placeInput.value === "receptie") labels.prepare = "Klaargelegd bij de Algemene Receptie";
      staffToast(labels[action] + ": " + id + (result.mailed ? ". De lener heeft een mail gekregen." : (action === "unprepare" ? "." : ". Let op: de mail aan de lener is niet verstuurd.")), !result.mailed && action !== "unprepare");
    } catch (error) { staffToast(error.message, true); }
    finally { staffBusy = false; await refreshStaff(false); }
  }
  var invData = null, invEditing = "", invAdding = false, invBusy = false, invAddPreset = "";
  var prodAdding = false, prodCategories = null, prodPhoto = null;
  var STATUS_LABEL = {inzetbaar: "Inzetbaar", concept: "Concept", buiten_gebruik: "Buiten gebruik", afgevoerd: "Afgevoerd"};
  var STATUS_COLOR = {inzetbaar: "#2e9d6a", concept: "#e2b400", buiten_gebruik: "#d9694f", afgevoerd: "#bbb"};
  function invToday() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function invDate(value) { return value ? new Date(value.length === 10 ? value + "T12:00:00" : value).toLocaleDateString("nl-NL", {day: "numeric", month: "short", year: "numeric"}) : ""; }
  function invShort(value) { return new Date(value).toLocaleString("nl-NL", {weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"}); }
  function invProductName(id) { var p = invData && invData.products.find(function (x) { return x.id === id; }); return p ? p.name : id; }
  function statusOptions(selected) {
    return Object.keys(STATUS_LABEL).map(function (key) { return '<option value="' + key + '"' + (key === selected ? " selected" : "") + '>' + STATUS_LABEL[key] + '</option>'; }).join("");
  }
  async function loadInventory() {
    if (!staffReady) return;
    try { invData = await api("/api/staff/requests?view=inventory"); }
    catch (error) { el("inventory-list").innerHTML = '<div class="panel"><p>' + esc(error.message) + '</p></div>'; return; }
    var select = el("inv-product"), current = select.value;
    var used = {}; invData.units.forEach(function (u) { used[u.product_id] = true; });
    select.innerHTML = '<option value="">Alle producten</option>' + invData.products.filter(function (p) { return used[p.id]; }).map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join("");
    select.value = current;
    renderSync();
    renderInventory();
  }
  function renderSync() {
    var sync = invData.sync, box = el("sync-status");
    if (!sync) { box.className = "sync-status"; box.innerHTML = '<p>Er is nog geen spreadsheet-versie verwerkt.</p>'; return; }
    var ok = sync.state === "success";
    var details = Array.isArray(sync.details) ? sync.details : [];
    box.className = "sync-status " + (ok ? "ok" : "bad");
    var refresh = '<button type="button" id="sync-now" class="secondary-button sync-now">Nu vernieuwen ↻</button>';
    box.innerHTML = ok
      ? '<p>✓ Gelijk met de spreadsheet. Laatste update: ' + esc(new Date(sync.created_at).toLocaleString("nl-NL")) + '</p>' + refresh
      : '<p><strong>De laatste wijziging in de spreadsheet is niet overgenomen</strong> (' + esc(new Date(sync.created_at).toLocaleString("nl-NL")) + '). Pas dit aan in de spreadsheet; daarna gaat het vanzelf.</p><ul class="sync-errors">' + details.slice(0, 20).map(function (line) { return '<li>' + esc(cleanSyncLine(line)) + '</li>'; }).join("") + '</ul>' + refresh;
  }
  function cleanSyncLine(line) {
    var text = typeof line === "string" ? line : JSON.stringify(line);
    var match = text.match(/"message":"((?:[^"\\]|\\.)*)"/);
    return match ? match[1] : text;
  }
  function invMatches(unit) {
    var q = el("inv-search").value.trim().toLowerCase(), product = el("inv-product").value, status = el("inv-status").value;
    if (unit.status === "afgevoerd" && !el("inv-show-retired").checked && status !== "afgevoerd") return false;
    if (product && unit.product_id !== product) return false;
    if (status && unit.status !== status) return false;
    if (q && [unit.code, unit.asset_number, unit.note, invProductName(unit.product_id)].join(" ").toLowerCase().indexOf(q) === -1) return false;
    return true;
  }
  function renderInventory() {
    if (!invData) return;
    var groups = {};
    invData.units.forEach(function (u) { (groups[u.product_id] = groups[u.product_id] || []).push(u); });
    var order = invData.products.map(function (p) { return p.id; }).filter(function (id) { return groups[id]; });
    Object.keys(groups).forEach(function (id) { if (order.indexOf(id) === -1) order.push(id); });
    var activeProduct = el("inv-product").value;
    el("inv-summary").innerHTML = order.map(function (id) {
      var list = groups[id].filter(function (u) { return u.status !== "afgevoerd"; });
      var counts = {inzetbaar: 0, concept: 0, buiten_gebruik: 0};
      var loaned = 0;
      list.forEach(function (u) { counts[u.status] = (counts[u.status] || 0) + 1; if (u.loaned) loaned++; });
      var free = counts.inzetbaar - loaned;
      var bar = ["inzetbaar", "concept", "buiten_gebruik"].map(function (k) { return counts[k] ? '<i style="flex:' + counts[k] + ';background:' + STATUS_COLOR[k] + '"></i>' : ""; }).join("");
      var bits = [counts.inzetbaar + " inzetbaar"];
      if (loaned) bits.push(loaned + " uitgeleend");
      if (counts.concept) bits.push(counts.concept + " concept");
      if (counts.buiten_gebruik) bits.push(counts.buiten_gebruik + " buiten gebruik");
      return '<button type="button" class="inv-tile' + (activeProduct === id ? " active" : "") + '" data-inv-product="' + esc(id) + '"><strong>' + esc(invProductName(id)) + '</strong><span class="big">' + Math.max(free, 0) + '<small> nu beschikbaar</small></span><small>' + esc(bits.join(" · ")) + '</small><span class="inv-bar">' + bar + '</span></button>';
    }).join("") || '<p class="quiet">Nog geen exemplaren.</p>';
    var html = order.map(function (id) {
      var rows = groups[id].filter(invMatches);
      if (!rows.length) return "";
      return '<section class="inv-group"><h3>' + esc(invProductName(id)) + ' <small>' + rows.length + (rows.length === 1 ? ' exemplaar' : ' exemplaren') + '</small></h3><table class="inv-table"><thead><tr><th>Nummer</th><th>Status</th><th>Nu</th><th class="hide-sm">Gecontroleerd</th><th class="hide-sm">Opmerking</th><th></th></tr></thead><tbody>' + rows.map(unitRow).join("") + '</tbody></table></section>';
    }).join("");
    el("inventory-list").innerHTML = html || '<div class="panel"><p>Geen exemplaren gevonden met deze filters.</p></div>';
  }
  function unitRow(u) {
    var now = u.loaned ? '<span class="pill loaned">' + (u.loaned.issued ? "Uitgeleend" : "Gereserveerd") + '</span><small>' + esc(u.loaned.name) + ' · tot ' + esc(invShort(u.loaned.until)) + '</small>'
      : u.next ? '<span class="pill reserved">Volgende: ' + esc(invShort(u.next.from)) + '</span><small>' + esc(u.next.name) + '</small>'
      : (u.status === "inzetbaar" ? '<small>Vrij</small>' : "");
    var row = '<tr class="' + (u.status === "afgevoerd" ? "retired" : "") + '"><td class="code">' + esc(u.code) + (u.asset_number ? '<small>SN ' + esc(u.asset_number) + '</small>' : '') + '</td><td><span class="pill ' + esc(u.status) + '">' + esc(STATUS_LABEL[u.status] || u.status) + '</span></td><td>' + now + '</td><td class="hide-sm">' + esc(invDate(u.checked_on) || "–") + '</td><td class="hide-sm note">' + esc(u.note || "") + '</td><td class="actions"><button type="button" class="small-button" data-inv-edit="' + esc(u.code) + '">' + (invEditing === u.code ? "Sluiten" : "Wijzigen") + '</button></td></tr>';
    if (invEditing !== u.code) return row;
    var warn = (u.loaned || u.next) ? '<p class="quiet full">Dit exemplaar heeft een reservering of uitlening, dus het kan pas na afronding op een andere status.</p>' : "";
    return row + '<tr class="inv-edit"><td colspan="6"><form class="inv-form" data-inv-form="' + esc(u.code) + '">' +
      '<label>Status<select name="status">' + statusOptions(u.status) + '</select></label>' +
      '<label>Gecontroleerd op<input type="date" name="checked_on" value="' + esc(u.checked_on || "") + '"></label>' +
      '<label>Serienummer<input name="asset_number" maxlength="120" value="' + esc(u.asset_number || "") + '"></label>' +
      '<label>Opmerking<input name="note" maxlength="500" value="' + esc(u.note || "") + '"></label>' + warn +
      '<div class="row-actions"><button type="submit" class="primary-button">Opslaan</button><button type="button" class="secondary-button" data-inv-edit="' + esc(u.code) + '">Annuleren</button>' +
      (u.status !== "afgevoerd" ? '<button type="button" class="secondary-button danger" data-inv-retire="' + esc(u.code) + '">Afvoeren</button>' : "") +
      '<button type="button" class="secondary-button danger" data-inv-delete="' + esc(u.code) + '" data-used="' + (u.deletable ? "" : "1") + '">Verwijderen</button>' +
      '</div></form></td></tr>';
  }
  function suggestCode(productId) {
    var codes = invData.units.filter(function (u) { return u.product_id === productId; }).map(function (u) { return u.code; });
    var best = null;
    codes.forEach(function (code) { var m = code.match(/^(.*?)(\d+)$/); if (m && (!best || Number(m[2]) > best.n)) best = {prefix: m[1], n: Number(m[2]), width: m[2].length}; });
    return best ? best.prefix + String(best.n + 1).padStart(best.width, "0") : productId.replace(/^ix-/, "ix-") + "-01";
  }
  function renderAddForm() {
    var form = el("inv-add");
    form.classList.toggle("hidden", !invAdding);
    if (!invAdding || !invData) return;
    var first = invAddPreset || el("inv-product").value || (invData.products[0] && invData.products[0].id) || "";
    invAddPreset = "";
    form.innerHTML = '<h3>Nieuw exemplaar</h3><div class="inv-form">' +
      '<label>Product<select name="product_id">' + invData.products.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === first ? " selected" : "") + '>' + esc(p.name) + '</option>'; }).join("") + '</select></label>' +
      '<label>Nummer<input name="code" required maxlength="80" value="' + esc(suggestCode(first)) + '"></label>' +
      '<label>Status<select name="status">' + statusOptions("inzetbaar") + '</select></label>' +
      '<label>Gecontroleerd op<input type="date" name="checked_on" value="' + invToday() + '"></label>' +
      '<label>Serienummer<input name="asset_number" maxlength="120"></label>' +
      '<label class="full">Opmerking<input name="note" maxlength="500"></label>' +
      '<div class="row-actions"><button type="submit" class="primary-button">Toevoegen</button><button type="button" class="secondary-button" id="inv-add-cancel">Annuleren</button></div></div>';
    form.elements.product_id.addEventListener("change", function () { form.elements.code.value = suggestCode(form.elements.product_id.value); });
    el("inv-add-cancel").addEventListener("click", function () { invAdding = false; renderAddForm(); });
  }
  // ---- Nieuw product: rij in blad Producten van de spreadsheet, foto rechtstreeks naar de opslag van het systeem. ----
  async function renderProductForm() {
    var form = el("prod-add");
    form.classList.toggle("hidden", !prodAdding);
    if (!prodAdding) return;
    if (!prodCategories) {
      form.innerHTML = '<p class="quiet">Categorieën ophalen uit de spreadsheet…</p>';
      try { prodCategories = (await post("/api/staff/request-action", {action: "product_form"})).categories; }
      catch (error) { form.innerHTML = '<p class="quiet">' + esc(error.message) + '</p><button type="button" class="secondary-button" id="prod-add-cancel">Sluiten</button>'; el("prod-add-cancel").addEventListener("click", closeProductForm); return; }
      if (!prodAdding) return;
    }
    prodPhoto = null;
    form.innerHTML = '<h3>Nieuw product</h3><p class="quiet">Het product komt als nieuwe rij in het blad Producten van de spreadsheet. Daarna voeg je er een exemplaar aan toe.</p><div class="inv-form">' +
      '<label class="full">Naam *<input name="name" required maxlength="120" placeholder="Bijvoorbeeld Polar Verity Sense"></label>' +
      '<label>Categorie *<select name="category_id" required><option value="">Kies…</option>' + prodCategories.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join("") + '</select></label>' +
      '<label class="full">Beschrijving *<textarea name="description" required maxlength="2000" rows="3"></textarea></label>' +
      '<div class="full prod-photo"><div class="prod-preview" id="prod-preview">Nog geen foto</div><label>Foto *<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"><small>Liefst een product op een witte of lege achtergrond. Het systeem maakt er een vierkante foto van met een witte rand.</small></label></div>' +
      '<p class="prod-section">Optioneel</p>' +
      '<label class="full">Korte zin<input name="one_liner" maxlength="160" placeholder="Bijvoorbeeld: Meet je hartslag tijdens elke beweging."><small>Staat op de productkaart in de catalogus.</small></label>' +
      '<label class="full">Toepassing in onderwijs<textarea name="education" maxlength="1000" rows="2"></textarea></label>' +
      '<label class="full">YouTube-link<input name="youtube_url" type="url" maxlength="200" placeholder="https://www.youtube.com/watch?v=…"></label>' +
      '<p class="prod-section">Instellingen</p>' +
      '<label>Tablet nodig<select name="tablet_rule"><option value="geen">Geen</option><option value="optioneel">Optioneel (iPad standaard aan)</option><option value="verplicht">Verplicht</option></select></label>' +
      '<label class="check"><input type="checkbox" name="featured"> Uitgelicht in de catalogus</label>' +
      '<label class="check"><input type="checkbox" name="visible"> Direct zichtbaar in de catalogus</label>' +
      '<label class="full">Let op bij dit product<textarea name="notice" maxlength="600" rows="2" placeholder="Leeg laten als er niets bijzonders is."></textarea></label>' +
      '<label class="full">Tekst bij het vinkje<input name="notice_ack" maxlength="300" placeholder="Ik heb dit gelezen."><small>De lener moet dit aanvinken voordat de aanvraag verstuurd kan worden.</small></label>' +
      '<div class="row-actions"><button type="submit" class="primary-button">Product toevoegen</button><button type="button" class="secondary-button" id="prod-add-cancel">Annuleren</button></div></div>';
    el("prod-add-cancel").addEventListener("click", closeProductForm);
    form.elements.photo.addEventListener("change", function () { prepareProductPhoto(form.elements.photo.files[0]); });
    form.elements.name.focus();
  }
  function closeProductForm() { prodAdding = false; prodPhoto = null; renderProductForm(); }
  // Foto vierkant maken (1000 x 1000, witte achtergrond, product passend in het midden) en als JPEG klaarzetten.
  function prepareProductPhoto(file) {
    var box = el("prod-preview");
    prodPhoto = null;
    if (!file) { box.textContent = "Nog geen foto"; return; }
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { box.textContent = "Kies een JPG, PNG of WebP"; return staffToast("Kies een foto als JPG, PNG of WebP.", true); }
    box.textContent = "Foto verwerken…";
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function () {
      var size = 1000, pad = 40, canvas = document.createElement("canvas");
      canvas.width = size; canvas.height = size;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, size, size);
      var scale = Math.min((size - 2 * pad) / img.naturalWidth, (size - 2 * pad) / img.naturalHeight);
      var w = img.naturalWidth * scale, h = img.naturalHeight * scale;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      URL.revokeObjectURL(url);
      canvas.toBlob(function (blob) {
        if (!blob) { box.textContent = "Foto lukt niet"; return; }
        prodPhoto = blob;
        box.innerHTML = '<img alt="Voorbeeld van de productfoto" src="' + canvas.toDataURL("image/jpeg", 0.7) + '">';
      }, "image/jpeg", 0.88);
    };
    img.onerror = function () { URL.revokeObjectURL(url); box.textContent = "Foto lukt niet"; staffToast("Deze foto kan niet worden geopend. Probeer een andere.", true); };
    img.src = url;
  }
  async function submitProduct(event) {
    event.preventDefault();
    if (invBusy) return;
    var form = el("prod-add"), f = form.elements, button = form.querySelector("button[type=submit]");
    if (!f.name.value.trim()) return staffToast("Vul de naam in.", true);
    if (!f.category_id.value) return staffToast("Kies een categorie.", true);
    if (!f.description.value.trim()) return staffToast("Vul de beschrijving in.", true);
    if (!prodPhoto) return staffToast("Voeg een foto toe.", true);
    invBusy = true; button.disabled = true; button.textContent = "Foto uploaden…";
    try {
      var slot = await post("/api/staff/request-action", {action: "product_upload", name: f.name.value});
      var upload = await fetch(slot.upload_url, {method: "PUT", headers: {"Content-Type": "image/jpeg", "x-upsert": "true"}, body: prodPhoto});
      if (!upload.ok) throw new Error("De foto kon niet worden geüpload. Probeer het opnieuw.");
      button.textContent = "Spreadsheet bijwerken…";
      var name = f.name.value.trim();
      var result = await post("/api/staff/request-action", {action: "product_add", product: {
        id: slot.id, image_name: slot.image_name, name: name, category_id: f.category_id.value, description: f.description.value,
        one_liner: f.one_liner.value, education: f.education.value, youtube_url: f.youtube_url.value, tablet_rule: f.tablet_rule.value,
        featured: f.featured.checked, visible: f.visible.checked, notice: f.notice.value, notice_ack: f.notice_ack.value}});
      prodAdding = false; prodPhoto = null; renderProductForm();
      await loadInventory();
      var known = invData && invData.products.some(function (p) { return p.id === result.id; });
      if (known) {
        invAddPreset = result.id; invAdding = true; renderAddForm();
        el("inv-add").scrollIntoView({behavior: "smooth", block: "center"});
        staffToast(name + " staat in de spreadsheet. Voeg nu een exemplaar toe, dan is het te lenen.");
      } else {
        staffToast(name + " staat in de spreadsheet. Over een paar minuten verschijnt het hier, daarna kun je een exemplaar toevoegen." + (result.warning ? " (" + result.warning + ")" : ""));
      }
    } catch (error) {
      staffToast(error.message, true);
      button.disabled = false; button.textContent = "Product toevoegen";
    } finally { invBusy = false; }
  }
  async function unitAction(action, unit, button, message) {
    if (invBusy) return;
    invBusy = true;
    if (button) { button.disabled = true; button.dataset.label = button.textContent; button.textContent = "Bezig…"; }
    try {
      await post("/api/staff/request-action", {action: action, unit: unit});
      invEditing = ""; invAdding = false;
      staffToast(message + " De spreadsheet is ook bijgewerkt.");
      renderAddForm();
      await loadInventory();
    } catch (error) {
      staffToast(error.message, true);
      if (button) { button.disabled = false; button.textContent = button.dataset.label; }
    } finally { invBusy = false; }
  }
  function bindInventory() {
    ["inv-search", "inv-product", "inv-status", "inv-show-retired"].forEach(function (id) { el(id).addEventListener(id === "inv-search" ? "input" : "change", renderInventory); });
    el("inv-add-toggle").addEventListener("click", function () { invAdding = !invAdding; if (invAdding && prodAdding) closeProductForm(); renderAddForm(); if (invAdding) el("inv-add").elements.code.focus(); });
    el("prod-add-toggle").addEventListener("click", function () { prodAdding = !prodAdding; if (prodAdding) { invAdding = false; renderAddForm(); } renderProductForm(); });
    el("prod-add").addEventListener("submit", submitProduct);
    el("inv-summary").addEventListener("click", function (event) {
      var tile = event.target.closest("[data-inv-product]"); if (!tile) return;
      el("inv-product").value = el("inv-product").value === tile.dataset.invProduct ? "" : tile.dataset.invProduct;
      renderInventory();
    });
    el("inventory-list").addEventListener("click", function (event) {
      var edit = event.target.closest("[data-inv-edit]");
      if (edit) { invEditing = invEditing === edit.dataset.invEdit ? "" : edit.dataset.invEdit; renderInventory(); return; }
      var del = event.target.closest("[data-inv-delete]");
      if (del) {
        var used = del.dataset.used === "1";
        var ask = "Exemplaar " + del.dataset.invDelete + " verwijderen? De regel verdwijnt ook uit de spreadsheet." + (used ? " Omdat het al eens is uitgeleend, blijft het voor de geschiedenis bewaard als afgevoerd. Lopende reserveringen verschijnen in de werklijst." : "");
        if (window.confirm(ask)) unitAction("unit_delete", {code: del.dataset.invDelete}, del, del.dataset.invDelete + (used ? " is uit de spreadsheet gehaald en afgevoerd." : " is verwijderd."));
      }
      var retire = event.target.closest("[data-inv-retire]");
      if (retire && window.confirm(retire.dataset.invRetire + " afvoeren? Het exemplaar blijft in de geschiedenis staan maar is niet meer te reserveren.")) unitAction("unit_update", {code: retire.dataset.invRetire, status: "afgevoerd"}, retire, retire.dataset.invRetire + " is afgevoerd.");
    });
    el("inventory-list").addEventListener("submit", function (event) {
      var form = event.target.closest("[data-inv-form]"); if (!form) return;
      event.preventDefault();
      var f = form.elements;
      if (f.status.value === "inzetbaar" && !f.checked_on.value) return staffToast("Vul een controledatum in om het exemplaar inzetbaar te maken.", true);
      unitAction("unit_update", {code: form.dataset.invForm, status: f.status.value, checked_on: f.checked_on.value, asset_number: f.asset_number.value, note: f.note.value}, form.querySelector("button[type=submit]"), form.dataset.invForm + " is opgeslagen.");
    });
    el("inv-add").addEventListener("submit", function (event) {
      event.preventDefault();
      var f = el("inv-add").elements;
      if (f.status.value === "inzetbaar" && !f.checked_on.value) return staffToast("Vul een controledatum in om het exemplaar inzetbaar te maken.", true);
      unitAction("unit_add", {product_id: f.product_id.value, code: f.code.value, status: f.status.value, checked_on: f.checked_on.value, asset_number: f.asset_number.value, note: f.note.value}, el("inv-add").querySelector("button[type=submit]"), f.code.value + " is toegevoegd.");
    });
  }
  async function loadFailedMail() {
    var box = el("failed-mail-list");
    box.textContent = "Berichten laden…";
    try {
      var data = await api("/api/staff/failed-mail");
      box.innerHTML = data.messages.length ? data.messages.map(function (mail) {
        return '<div class="mail-card"><strong>' + esc(mail.subject) + '</strong><p>Aan ' + esc(mail.recipient) + ' · ' + esc(new Date(mail.created_at).toLocaleString("nl-NL")) + '</p><button type="button" class="secondary-button" data-resend="' + mail.id + '">Opnieuw verzenden</button></div>';
      }).join("") : '<p>Geen mislukte berichten.</p>';
    } catch (error) { box.textContent = error.message; }
  }
  async function loadBootstrap() {
    var data = await api("/api/bootstrap");
    products = data.products;
    CLOSURES = data.closures || [];
    loadCart();
    renderCategories(); renderCatalog(); renderProducts();
  }

  function wireEvents() {
    document.querySelectorAll("[data-view]").forEach(function (button) { button.addEventListener("click", function () { showView(button.dataset.view); }); });
    ["start-input", "end-input"].forEach(function (id) { el(id).addEventListener("change", loadAvailability); });
    el("category-list").addEventListener("click", function (event) {
      var button = event.target.closest("[data-category]");
      if (button) { category = button.dataset.category; renderCategories(); renderCatalog(); }
    });
    el("cat-start").addEventListener("change", loadCatalogAvailability);
    el("cat-end").addEventListener("change", loadCatalogAvailability);
    el("cat-only").addEventListener("change", renderCatalog);
    el("cat-clear").addEventListener("click", function () { el("cat-start").value = ""; el("cat-end").value = ""; el("cat-only").checked = false; loadCatalogAvailability(); });
    el("catalog-period").addEventListener("submit", function (event) { event.preventDefault(); });
    el("catalog-grid").addEventListener("click", function (event) {
      var button = event.target.closest("[data-open]"); if (button) openProduct(button.dataset.open);
      var add = event.target.closest("[data-add]");
      if (add && addFromCatalog(add.dataset.add)) renderCatalog();
    });
    el("week-prev").addEventListener("click", function () { if (weekOffset > 0) { weekOffset--; loadCalendar(); } });
    el("week-next").addEventListener("click", function () { weekOffset++; loadCalendar(); });
    el("start-loan").addEventListener("click", startLoan);
    el("day-strip").addEventListener("click", function (event) {
      var button = event.target.closest("[data-day]");
      if (!button) return;
      var day = button.dataset.day;
      if (isWeekend(day)) return;
      el("start-input").value = pickupOn(day);
      el("end-input").value = nextWorkday(el("start-input").value.slice(0, 10)) + "T10:00";
      startLoan();
    });
    el("product-grid").addEventListener("click", function (event) {
      var remove = event.target.closest("[data-remove]");
      var plus = event.target.closest("[data-plus]");
      var minus = event.target.closest("[data-minus]");
      if (event.target.closest("[data-view-catalog]")) { showView("catalog"); return; }
      if (remove) { delete selected[remove.dataset.remove]; delete lineStatus[remove.dataset.remove]; renderProducts(); renderCatalog(); loadAvailability(); }
      if (plus) { var more = selected[plus.dataset.plus]; if (more && cartUnits() < MAX_UNITS) { more.quantity = Math.min(MAX_UNITS, more.quantity + 1); renderProducts(); loadAvailability(); } }
      if (minus) { var less = selected[minus.dataset.minus]; if (less && less.quantity > 1) { less.quantity--; renderProducts(); loadAvailability(); } }
    });
    function onTabletToggle(event) {
      if (event.target.matches("[data-optional]")) { selected[event.target.dataset.optional].tablet = event.target.checked; renderProducts(); loadAvailability(); }
      if (event.target.matches("[data-unit]")) {
        var pick = selected[event.target.dataset.unit]; if (!pick) return;
        var list = (pick.units || []).filter(function (c) { return c !== event.target.value; });
        if (event.target.checked) list.push(event.target.value);
        list.sort(); pick.units = list; pick.quantity = list.length || 1;
        renderProducts(); loadAvailability();
      }
    }
    el("product-grid").addEventListener("change", onTabletToggle);
    el("selection-summary").addEventListener("change", onTabletToggle);
    el("request-form").addEventListener("submit", submitRequest);
    el("request-form").addEventListener("change", function (event) {
      var id = event.target.getAttribute && event.target.getAttribute("data-notice-ack");
      if (id) { noticeAcks[id] = event.target.checked; event.target.setCustomValidity(""); }
    });
    el("request-form").addEventListener("invalid", function (event) {
      if (event.target.hasAttribute && event.target.hasAttribute("data-notice-ack")) event.target.setCustomValidity("Vink dit aan om je aanvraag te kunnen versturen.");
    }, true);
    el("status-content").addEventListener("click", function (event) { var b = event.target.closest("[data-status-action]"); if (b) statusAction(b.dataset.statusAction); });
    el("staff-login").addEventListener("submit", async function (event) {
      event.preventDefault();
      showFeedback("login-feedback", "");
      try { await post("/api/staff/login", {email: el("staff-email").value, password: el("staff-password").value}); el("staff-password").value = ""; await loadStaff(); }
      catch (error) { showFeedback("login-feedback", error.message, true); }
    });
    el("forgot-button").addEventListener("click", async function () {
      if (!el("staff-email").value) { showFeedback("login-feedback", "Vul eerst je e-mailadres in.", true); return; }
      try { var data = await post("/api/staff/code", {email: el("staff-email").value}); showFeedback("login-feedback", data.message); }
      catch (error) { showFeedback("login-feedback", error.message, true); }
    });
    el("staff-reset").addEventListener("submit", async function (event) {
      event.preventDefault();
      var first = el("reset-password").value, second = el("reset-password2").value;
      if (first !== second) { showFeedback("reset-feedback", "De twee wachtwoorden zijn niet gelijk.", true); return; }
      try {
        await post("/api/staff/login", {reset_token: resetToken, password: first});
        resetToken = "";
        window.history.replaceState({}, "", "/beheer");
        el("staff-reset").classList.add("hidden");
        await loadStaff();
      } catch (error) { showFeedback("reset-feedback", error.message, true); }
    });
    el("staff-requests").addEventListener("click", function (event) { var b = event.target.closest("[data-staff-action]"); if (b) staffAction(b.dataset.id, b.dataset.staffAction, b); });
    bindLineEditor(el("staff-requests"), function (box) {
      var form = box.closest("[data-edit-form]"), req = form && staffData.requests.find(function (r) { return r.id === form.dataset.editForm; });
      return {busy: editBusy, own: req ? req.units.map(function (u) { return u.code; }) : []};
    });
    bindLineEditor(el("staff-new"), function () { return {busy: newBusy, own: []}; });
    bindWorkshopFields(el("staff-new")); bindWorkshopFields(el("staff-requests"));
    el("staff-requests").addEventListener("submit", function (event) {
      event.preventDefault();
      if (event.target.dataset.editForm) submitEdit(event.target);
      if (event.target.dataset.mailForm) submitMail(event.target);
    });
    el("staff-requests").addEventListener("click", function (event) {
      if (event.target.closest("[data-edit-cancel]")) { editingId = ""; rerenderStaff(); }
      if (event.target.closest("[data-mail-skip]")) { mailDraft = null; staffToast("Opgeslagen zonder mail."); rerenderStaff(); }
    });
    el("staff-stats").addEventListener("click", function (event) { var b = event.target.closest("[data-jump]"); if (b && el(b.dataset.jump)) el(b.dataset.jump).scrollIntoView({behavior: "smooth", block: "start"}); });
    el("staff-refresh").addEventListener("click", function () { refreshStaff(true); });
    el("staff-new-button").addEventListener("click", function () { openNewBooking(false); });
    el("staff-workshop-button").addEventListener("click", function () { openNewBooking(true); });
    document.addEventListener("visibilitychange", function () { if (!document.hidden && staffReady) refreshStaff(false); });
    el("requests-tab").addEventListener("click", function () { showTab("requests"); });
    el("overview-tab").addEventListener("click", function () { showTab("overview"); loadOverview(!!ovData); });
    el("overview-panel").addEventListener("click", function (event) {
      var open = event.target.closest("[data-ov-open]"), move = event.target.closest("[data-ov-move]"), weeks = event.target.closest("[data-ov-weeks]"), more = event.target.closest("[data-ov-week]");
      if (open) return openFromOverview(open.dataset.ovOpen);
      if (move) { var m = Number(move.dataset.ovMove); ovOffset = m ? ovOffset + m : 0; ovData = null; return loadOverview(false); }
      if (weeks) {
        ovWeeks = Number(weeks.dataset.ovWeeks); ovData = null;
        try { window.localStorage.setItem("ixperium-overzicht-weken", String(ovWeeks)); } catch (e) { /* geen opslag */ }
        return loadOverview(false);
      }
      if (more) { ovWeeks = 1; ovOffset = daysBetween(mondayOf(todayKey()), more.dataset.ovWeek) / 7; ovData = null; loadOverview(false); }
    });
    el("closures-tab").addEventListener("click", function () { showTab("closures"); renderClosures(); });
    el("report-tab").addEventListener("click", function () {
      showTab("report");
      var form = el("report-form");
      if (!form.elements.from.value) { var r = reportRange("school"); form.elements.from.value = r[0]; form.elements.to.value = r[1]; loadReport(form); }
    });
    el("report-form").addEventListener("submit", function (event) { event.preventDefault(); loadReport(event.target); });
    el("report-form").addEventListener("click", function (event) {
      var b = event.target.closest("[data-range]"); if (!b) return;
      var r = reportRange(b.dataset.range), form = el("report-form");
      form.elements.from.value = r[0]; form.elements.to.value = r[1]; loadReport(form);
    });
    el("closure-form").addEventListener("submit", function (event) { event.preventDefault(); submitClosure(event.target); });
    el("closure-form").elements.whole.addEventListener("change", function (event) { el("closure-form").querySelectorAll("[data-time]").forEach(function (x) { x.classList.toggle("hidden", event.target.checked); }); });
    el("closure-form").elements.from.addEventListener("change", function (event) { var to = el("closure-form").elements.to; if (!to.value || to.value < event.target.value) to.value = event.target.value; });
    el("closure-list").addEventListener("click", function (event) { var b = event.target.closest("[data-closure-delete]"); if (b) deleteClosure(b.dataset.closureDelete); });
    bindInventory();
    bindAccounts();
    el("sync-status").addEventListener("click", async function (event) {
      var b = event.target.closest("#sync-now"); if (!b) return;
      b.disabled = true; b.textContent = "Bezig met ophalen…";
      try {
        var r = await post("/api/staff/request-action", {action: "sync_now"});
        staffToast(r.state === "published" ? "Voorraad bijgewerkt vanuit de spreadsheet." : "Alles was al gelijk met de spreadsheet.");
      } catch (error) { staffToast(error.message, true); }
      await loadInventory();
    });
    el("staff-logout").addEventListener("click", async function () {
      try { await post("/api/staff/login", {logout: true}); } catch (error) { /* sessie is mogelijk al verlopen */ }
      staffReady = false; staffMe = null;
      if (staffTimer) { window.clearInterval(staffTimer); staffTimer = null; }
      el("staff-dashboard").classList.add("hidden");
      el("staff-login").classList.remove("hidden");
      el("staff-password").value = "";
      showFeedback("login-feedback", "Je bent uitgelogd.", false);
    });
    el("inventory-tab").addEventListener("click", function () { loadInventory(); showTab("inventory"); });
    el("failed-mail-refresh").addEventListener("click", loadFailedMail);
    el("failed-mail-list").addEventListener("click", async function (event) {
      var button = event.target.closest("[data-resend]");
      if (!button) return;
      button.disabled = true;
      try { await post("/api/staff/failed-mail", {id: Number(button.dataset.resend)}); await loadFailedMail(); }
      catch (error) { window.alert(error.message); button.disabled = false; }
    });
  }

  async function start() {
    if (window.location.pathname === "/beheer") document.body.classList.add("admin-route");
    var firstDay = nextWorkday(dateInput(new Date()).slice(0, 10));
    el("start-input").value = firstDay + "T10:00";
    el("end-input").value = nextWorkday(firstDay) + "T10:00";
    wireEvents();
    try { await loadBootstrap(); }
    catch (error) { showFeedback("request-feedback", "App kon niet laden: " + error.message, true); }
    // Na het laden van de sluitingsdagen: standaard ophaalmoment niet vroeger dan de voorbereidingstijd toelaat.
    if (el("start-input").value < earliestPickup()) {
      el("start-input").value = earliestPickup();
      el("end-input").value = nextWorkday(earliestPickup().slice(0, 10)) + "T10:00";
    }
    var params = new URLSearchParams(window.location.search);
    var chosen = params.get("product");
    // Link vanaf de Smart Mirror: ?product=…&ophalen=JJJJ-MM-DDTUU:MM&inleveren=… (Nederlandse tijd).
    var linkStart = params.get("ophalen"), linkEnd = params.get("inleveren"), stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
    var linkPeriod = stamp.test(linkStart || "") && stamp.test(linkEnd || "") && linkEnd > linkStart;
    if (linkPeriod) { el("cat-start").value = linkStart; el("cat-end").value = linkEnd; loadCatalogAvailability(); }
    if (chosen && productById(chosen)) {
      openProduct(chosen);
      // Met periode meteen naar het aanvraagformulier; de check daar meldt sluitingsdagen of bezetting.
      if (linkPeriod) { el("start-input").value = linkStart; el("end-input").value = linkEnd; startLoan(); }
    }
    if (params.has("verify")) {
      try { var result = await post("/api/verify", {token: params.get("verify")}); statusToken = new URL(result.status_url).searchParams.get("request"); window.history.replaceState({}, "", "/?request=" + encodeURIComponent(statusToken)); await showStatus(); window.alert(result.message); }
      catch (error) { window.alert(error.message); showView("catalog"); }
    } else if (params.has("request")) { statusToken = params.get("request"); await showStatus(); }
    else if (window.location.pathname === "/beheer") {
      var herstel = window.location.hash.match(/herstel=([A-Za-z0-9_-]+)/);
      var reservering = window.location.hash.match(/reservering=([A-Za-z0-9-]{4,40})/);
      if (reservering) focusCode = reservering[1].toUpperCase();
      if (herstel) {
        resetToken = herstel[1];
        window.history.replaceState({}, "", "/beheer");
        showView("staff");
        el("staff-login").classList.add("hidden");
        el("staff-reset").classList.remove("hidden");
        el("reset-password").focus();
      } else showView("staff");
    }
  }
  document.addEventListener("DOMContentLoaded", start);
})();
