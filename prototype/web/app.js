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
  var viewIds = ["catalog", "detail", "availability", "loan", "status", "staff", "outbox"];
  var stateNames = {
    unverified: "Wacht op e-mailbevestiging", unavailable: "Niet meer beschikbaar",
    pending: "In behandeling", proposed: "Voorstel gedaan", confirmed: "Bevestigd",
    issued: "Uitgegeven", returned: "Ingeleverd", rejected: "Afgewezen", cancelled: "Geannuleerd"
  };

  function el(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return {"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[char];
    });
  }
  function statusName(value) { return stateNames[value] || value; }
  function dateLabel(value) {
    if (!value) return "—";
    var date = new Date(value + ":00");
    return date.toLocaleString("nl-NL", {day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit"});
  }
  function dateInput(date) {
    function pad(n) { return String(n).padStart(2, "0"); }
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }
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
    document.querySelectorAll(".nav-button").forEach(function (button) { button.classList.toggle("active", button.dataset.view === view || (button.dataset.view === "catalog" && ["detail", "availability", "loan"].indexOf(view) !== -1)); });
    window.scrollTo(0, 0);
    if (view === "outbox") loadOutbox();
    if (view === "staff") loadStaff();
    if (view === "availability") loadCalendar();
  }
  function productById(id) { return products.find(function (product) { return product.id === id; }); }
  function selectedItems() {
    return Object.keys(selected).map(function (id) {
      return {product_id: id, quantity: selected[id].quantity, tablet: !!selected[id].tablet};
    });
  }

  function renderCategories() {
    var categories = ["Alles"].concat(Array.from(new Set(products.map(function (product) { return product.category; }))));
    el("category-list").innerHTML = categories.map(function (name) {
      return '<button type="button" class="chip ' + (category === name ? "active" : "") + '" data-category="' + esc(name) + '">' + esc(name) + "</button>";
    }).join("");
  }
  function productImage(product) {
    return product.image ? '<img src="/assets/' + encodeURIComponent(product.image) + '" alt="' + esc(product.name) + '">' : '<span class="tablet-icon" aria-hidden="true">' + (product.kind === "software" ? "◈" : "▣") + '</span>';
  }
  function renderCatalog() {
    var shown = products.filter(function (product) { return category === "Alles" || product.category === category; });
    el("catalog-grid").innerHTML = shown.map(function (product) {
      return '<article class="product-card"><div class="product-image">' + productImage(product) + '</div><div class="product-body"><span class="product-category">' + esc(product.category) + '</span><h3>' + esc(product.name) + '</h3><p>' + esc(product.one_liner || product.description) + '</p><button type="button" class="small-button" data-open="' + esc(product.id) + '">Bekijk product →</button></div></article>';
    }).join("");
  }
  function openProduct(id) {
    var product = productById(id);
    if (!product) return;
    currentProductId = id;
    selected = {};
    availability = null;
    weekOffset = 0;
    var description = product.description;
    var education = product.education ? '<details class="education-details"><summary>In het onderwijs</summary><p>' + esc(product.education) + '</p></details>' : "";
    var tabletNote = product.kind === "software" ? "Bij deze app wordt automatisch een geschikte " + (product.device_name || "apparaat") + " gereserveerd. De licentie moet voor de hele leenperiode geldig zijn." : (product.tablet_mode === "required" ? "Bij dit product hoort verplicht een geschikte iXperium-tablet." : (product.tablet_mode === "optional" ? "Je kunt een geschikte iXperium-tablet toevoegen." : ""));
    el("availability-product").innerHTML = '<div class="detail-layout"><div class="detail-image">' + productImage(product) + '</div><div class="detail-copy"><span class="product-category">' + esc(product.category) + '</span><h1>' + esc(product.name) + '</h1><p>' + esc(description) + '</p>' + education + (tabletNote ? '<p class="tablet-note">' + esc(tabletNote) + '</p>' : "") + '</div></div>';
    showView("availability");
  }
  function startLoan() {
    if (!currentProductId) return;
    if (!selected[currentProductId]) selected[currentProductId] = {quantity: 1, tablet: false};
    availability = null;
    renderProducts();
    showView("loan");
    loadAvailability();
  }
  function renderProducts() {
    var shown = products;
    el("product-grid").innerHTML = shown.map(function (product) {
      var inCart = selected[product.id];
      var known = availability && availability[product.id] && availability[product.id].total !== null;
      var free = known ? availability[product.id].free : 0;
      var image = productImage(product);
      var tablet = "";
      if (inCart && product.kind === "software") tablet = '<div class="tablet-row">✓ Geschikte ' + esc(product.device_name || "apparaat") + ' inbegrepen</div>';
      if (inCart && product.tablet_mode === "required") tablet = '<div class="tablet-row">✓ iXperium-tablet verplicht inbegrepen</div>';
      if (inCart && product.tablet_mode === "optional") tablet = '<label class="tablet-row"><input type="checkbox" data-optional="' + esc(product.id) + '" ' + (inCart.tablet ? "checked" : "") + '> iXperium-tablet toevoegen</label>';
      return '<article class="product-card ' + (inCart ? "selected" : "") + '"><div class="product-image">' + image + '</div><div class="product-body"><span class="product-category">' + esc(product.category) + '</span><h3>' + esc(product.name) + '</h3><p>' + esc(product.description) + '</p><div class="product-footer"><span class="stock ' + (free < 1 ? "empty" : "") + '">' + (!known ? "Beschikbaarheid nog niet bekend" : (esc(free) + ' vrij van ' + esc(product.total))) + '</span><button type="button" class="small-button ' + (inCart ? "selected" : "") + '" data-select="' + esc(product.id) + '" ' + (!inCart && free < 1 ? "disabled" : "") + '>' + (inCart ? "Gekozen ✓" : "Voeg toe +") + '</button></div>' + (inCart ? '<div class="quantity-row">Aantal <button type="button" data-minus="' + esc(product.id) + '" aria-label="Minder ' + esc(product.name) + '">−</button><strong>' + inCart.quantity + '×</strong><button type="button" data-plus="' + esc(product.id) + '" aria-label="Meer ' + esc(product.name) + '" ' + (inCart.quantity >= free ? "disabled" : "") + '>+</button></div>' : "") + tablet + '</div></article>';
    }).join("");
    renderSummary();
  }
  function renderSummary() {
    var items = selectedItems();
    if (!items.length) {
      el("selection-summary").innerHTML = '<p class="quiet">Je hebt nog geen materiaal gekozen. Kies hierboven één of meer producten.</p>';
      return;
    }
    el("selection-summary").innerHTML = items.map(function (item) {
      var product = productById(item.product_id);
      var note = product.kind === "software" ? "Inclusief geschikte " + (product.device_name || "apparaat") : (product.tablet_mode === "required" ? "Inclusief verplichte tablet" : (item.tablet ? "Inclusief optionele tablet" : ""));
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
        var unknown = product.total === null || day.free === null;
        var state = unknown ? "onbekend" : (day.free ? "vrij" : "niet vrij");
        var labelText = unknown ? "Beschikbaarheid nog niet bekend" : (day.free ? day.free + " vrij" : "Niet vrij");
        return '<button type="button" class="day-card ' + (unknown ? "unknown" : (day.free ? "" : "full")) + '" data-day="' + day.date + '" aria-label="' + esc(label + ": " + labelText) + '"><small>' + esc(weekday) + '</small><strong>' + esc(label) + '</strong><span>' + esc(labelText) + '</span><small class="sr-only">' + state + '</small></button>';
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
    el("exact-availability").textContent = "Volledige combinatie controleren…";
    el("exact-availability").classList.remove("unavailable");
    try {
      var data = await api("/api/availability?start=" + encodeURIComponent(start) + "&end=" + encodeURIComponent(end));
      if (request !== availabilityRequest) return;
      availability = data.availability;
      renderProducts();
      var items = selectedItems();
      if (!items.length) { el("exact-availability").textContent = "Kies ten minste één materiaal."; return; }
      var check = await post("/api/check", {start: start, end: end, items: items});
      if (request !== availabilityRequest) return;
      exactAvailable = check.available;
      el("exact-availability").textContent = check.available ? "De volledige combinatie is voor deze periode vrij. Een aanvraag is pas definitief na beoordeling." : "Deze combinatie is niet volledig vrij. Kies een andere periode of pas je selectie aan.";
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

  async function submitRequest(event) {
    event.preventDefault();
    var items = selectedItems();
    if (!items.length) return showFeedback("request-feedback", "Kies eerst een materiaal.", true);
    if (!exactAvailable) return showFeedback("request-feedback", "Controleer eerst de beschikbaarheid van de volledige combinatie.", true);
    var button = el("request-form").querySelector("button[type=submit]");
    button.disabled = true;
    showFeedback("request-feedback", "Aanvraag wordt klaargezet…");
    try {
      var check = await post("/api/check", {start: el("start-input").value, end: el("end-input").value, items: items});
      if (!check.available) throw new Error("De combinatie is intussen niet meer vrij. Kies een andere periode.");
      var data = await post("/api/request", {
        name: el("name-input").value, email: el("email-input").value,
        start: el("start-input").value, end: el("end-input").value, items: items
      });
      showFeedback("request-feedback", "Aanvraag " + data.id + " klaargezet. Open het testpostvak en klik op de bevestigingslink.");
      await loadMailCount();
    } catch (error) { showFeedback("request-feedback", error.message, true); }
    finally { button.disabled = false; }
  }

  async function showStatus() {
    showView("status");
    el("status-content").textContent = "Aanvraag laden…";
    try {
      var data = await api("/api/request?token=" + encodeURIComponent(statusToken));
      var req = data.request;
      var units = req.units.length ? '<p><strong>Gereserveerde exemplaren:</strong> ' + req.units.map(function (unit) { return esc(unit.code); }).join(", ") + "</p>" : "";
      var actions = "";
      if (["pending", "proposed", "confirmed"].indexOf(req.status) !== -1) actions += '<button class="secondary-button" type="button" data-status-action="cancel">Aanvraag annuleren</button>';
      if (req.status === "proposed") actions = '<button class="primary-button" type="button" data-status-action="accept">Voorstel accepteren</button><button class="secondary-button" type="button" data-status-action="decline">Voorstel afwijzen</button>' + actions;
      el("status-content").innerHTML = '<span class="status-badge ' + (req.overdue ? "overdue" : "") + '">' + esc(req.overdue ? "Te laat" : statusName(req.status)) + '</span><h2>Aanvraag ' + esc(req.id) + '</h2><p>Voor ' + esc(req.name) + '</p><div class="status-detail"><div><small>Ophalen</small><strong>' + esc(dateLabel(req.start)) + '</strong></div><div><small>Inleveren</small><strong>' + esc(dateLabel(req.end)) + '</strong></div></div><h3>Materialen</h3><ul>' + req.items.map(function (item) { return '<li>' + item.quantity + '× ' + esc(item.name) + (item.tablet ? " + optionele tablet" : "") + '</li>'; }).join("") + '</ul>' + units + '<p class="quiet">Een aanvraag is pas definitief na goedkeuring. Ophalen en terugbrengen gebeurt bij de iXperium Playground.</p><div class="status-actions">' + actions + '</div><p id="status-feedback" class="feedback" role="status"></p>';
    } catch (error) { el("status-content").textContent = error.message; }
  }
  async function statusAction(action) {
    if (action === "cancel" && !window.confirm("Wil je deze aanvraag annuleren?")) return;
    try { await post("/api/request/action", {token: statusToken, action: action}); await showStatus(); }
    catch (error) { showFeedback("status-feedback", error.message, true); }
  }

  async function loadMailCount() {
    try { var data = await api("/api/outbox"); el("mail-count").textContent = data.messages.length; } catch (error) { /* teller is niet essentieel */ }
  }
  async function loadOutbox() {
    el("outbox-list").textContent = "Berichten laden…";
    try {
      var data = await api("/api/outbox");
      el("mail-count").textContent = data.messages.length;
      el("outbox-list").innerHTML = data.messages.length ? data.messages.map(function (mail) {
        return '<article class="mail-card"><small>Aan ' + esc(mail.recipient) + '</small><h3>' + esc(mail.subject) + '</h3><p>' + esc(mail.body) + '</p>' + (mail.link ? '<a href="' + esc(mail.link) + '">Open link ↗</a>' : "") + '</article>';
      }).join("") : '<div class="panel"><p>Er zijn nog geen testberichten.</p></div>';
    } catch (error) { el("outbox-list").textContent = error.message; }
  }

  async function loadStaff() {
    try {
      var data = await api("/api/staff/requests");
      staffReady = true;
      el("staff-login").classList.add("hidden");
      el("staff-dashboard").classList.remove("hidden");
      renderStaffRequests(data.requests);
      await loadInventory();
    } catch (error) {
      staffReady = false;
      el("staff-login").classList.remove("hidden");
      el("staff-dashboard").classList.add("hidden");
    }
  }
  function renderStaffRequests(requests) {
    var active = requests.filter(function (req) { return req.status === "pending"; }).length;
    var issued = requests.filter(function (req) { return req.status === "issued"; }).length;
    var overdue = requests.filter(function (req) { return req.overdue; }).length;
    el("staff-stats").innerHTML = '<div class="stat"><strong>' + active + '</strong><span>Te beoordelen</span></div><div class="stat"><strong>' + issued + '</strong><span>Uitgegeven</span></div><div class="stat"><strong>' + overdue + '</strong><span>Te laat</span></div>';
    el("staff-requests").innerHTML = requests.length ? requests.map(function (req) {
      var actions = "";
      if (req.status === "pending") actions = '<button class="primary-button" data-staff-action="approve" data-id="' + esc(req.id) + '">Goedkeuren</button><button class="secondary-button" data-staff-action="reject" data-id="' + esc(req.id) + '">Afwijzen</button><button class="secondary-button" data-staff-action="propose" data-id="' + esc(req.id) + '">Andere periode voorstellen</button>';
      if (req.status === "confirmed") actions = '<button class="primary-button" data-staff-action="issue" data-id="' + esc(req.id) + '">Markeer uitgegeven</button><button class="secondary-button" data-staff-action="reject" data-id="' + esc(req.id) + '">Annuleren</button>';
      if (req.status === "issued") actions = '<button class="primary-button" data-staff-action="return" data-id="' + esc(req.id) + '">Markeer ingeleverd</button>';
      return '<article class="request-card"><span class="status-badge ' + (req.overdue ? "overdue" : "") + '">' + esc(req.overdue ? "Te laat" : statusName(req.status)) + '</span><h3>' + esc(req.id) + ' · ' + esc(req.name) + '</h3><p>' + esc(req.email) + '<br>' + esc(dateLabel(req.start)) + ' → ' + esc(dateLabel(req.end)) + '<br>' + req.items.map(function (item) { return item.quantity + '× ' + esc(item.name); }).join(" · ") + '</p><p class="quiet">' + req.units.map(function (unit) { return esc(unit.code); }).join(" · ") + '</p><div class="status-actions">' + actions + '</div></article>';
    }).join("") : '<div class="panel"><p>Nog geen aanvragen.</p></div>';
  }
  async function staffAction(id, action) {
    var payload = {id: id, action: action};
    if (action === "propose") {
      var start = window.prompt("Nieuw ophaalmoment (JJJJ-MM-DDTUU:MM)", el("start-input").value);
      if (!start) return;
      var end = window.prompt("Nieuw inlevermoment (JJJJ-MM-DDTUU:MM)", el("end-input").value);
      if (!end) return;
      payload.start = start;
      payload.end = end;
    }
    if (action === "reject" && !window.confirm("Deze aanvraag afwijzen of annuleren?")) return;
    try { await post("/api/staff/request-action", payload); await loadStaff(); await loadAvailability(); }
    catch (error) { window.alert(error.message); }
  }
  async function loadInventory() {
    if (!staffReady) return;
    var data = await api("/api/staff/inventory");
    var sync = data.sync;
    var details = sync ? JSON.parse(sync.details_json || "null") : null;
    el("sync-status").innerHTML = sync ? '<p><strong>Laatste controle:</strong> ' + esc(new Date(sync.created_ts * 1000).toLocaleString("nl-NL")) + '<br><strong>Resultaat:</strong> ' + esc(sync.state === "success" ? "Gepubliceerd" : "Niet gepubliceerd") + '</p>' + (sync.state === "error" ? '<ul class="sync-errors">' + (Array.isArray(details) ? details : []).map(function (issue) { return '<li>' + esc(issue) + '</li>'; }).join("") + '</ul>' : '<p>' + esc(details ? details.products + " producten en " + details.units + " echte exemplaren" : "") + '</p>') : '<p>Er is nog geen Excel-versie verwerkt. Demonstratie-exemplaren zijn geen echte voorraad.</p>';
    el("inventory-list").innerHTML = data.units.length ? data.units.map(function (unit) {
      var product = data.products.find(function (item) { return item.id === unit.product_id; });
      return '<div class="unit-card"><div><strong>' + esc(unit.code) + '</strong><small>' + esc(product ? product.name : unit.product_id) + ' · Excel: ' + esc(unit.source_status) + (unit.active ? "" : " · Tijdelijk geblokkeerd") + '</small></div><button type="button" class="small-button" data-unit-toggle="' + unit.id + '" data-unit-active="' + unit.active + '" ' + (unit.source_status !== "inzetbaar" ? "disabled" : "") + '>' + (unit.active ? "Tijdelijk blokkeren" : "Blokkade opheffen") + '</button></div>';
    }).join("") : '<div class="panel"><p>Er zijn nog geen echte exemplaren geregistreerd. Vul ze in op het Excel-blad Exemplaren en controleer de inventaris.</p></div>';
  }
  async function loadBootstrap() {
    var data = await api("/api/bootstrap");
    products = data.products;
    renderCategories(); renderCatalog(); renderProducts();
  }

  function wireEvents() {
    document.querySelectorAll("[data-view]").forEach(function (button) { button.addEventListener("click", function () { showView(button.dataset.view); }); });
    ["start-input", "end-input"].forEach(function (id) { el(id).addEventListener("change", loadAvailability); });
    el("category-list").addEventListener("click", function (event) {
      var button = event.target.closest("[data-category]");
      if (button) { category = button.dataset.category; renderCategories(); renderCatalog(); }
    });
    el("catalog-grid").addEventListener("click", function (event) { var button = event.target.closest("[data-open]"); if (button) openProduct(button.dataset.open); });
    el("week-prev").addEventListener("click", function () { if (weekOffset > 0) { weekOffset--; loadCalendar(); } });
    el("week-next").addEventListener("click", function () { weekOffset++; loadCalendar(); });
    el("start-loan").addEventListener("click", startLoan);
    el("day-strip").addEventListener("click", function (event) {
      var button = event.target.closest("[data-day]");
      if (!button) return;
      var day = button.dataset.day;
      var next = new Date(day + "T12:00:00"); next.setDate(next.getDate() + 1);
      el("start-input").value = day + "T10:00";
      el("end-input").value = dateInput(next).slice(0, 10) + "T10:00";
      startLoan();
    });
    el("product-grid").addEventListener("click", function (event) {
      var select = event.target.closest("[data-select]");
      var plus = event.target.closest("[data-plus]");
      var minus = event.target.closest("[data-minus]");
      if (select) { var id = select.dataset.select; if (selected[id]) delete selected[id]; else selected[id] = {quantity: 1, tablet: false}; renderProducts(); loadAvailability(); }
      if (plus) { var more = selected[plus.dataset.plus]; if (more) { more.quantity = Math.min(20, more.quantity + 1); renderProducts(); loadAvailability(); } }
      if (minus) { var less = selected[minus.dataset.minus]; if (less) { less.quantity--; if (!less.quantity) delete selected[minus.dataset.minus]; renderProducts(); loadAvailability(); } }
    });
    el("product-grid").addEventListener("change", function (event) {
      if (event.target.matches("[data-optional]")) { selected[event.target.dataset.optional].tablet = event.target.checked; renderSummary(); loadAvailability(); }
    });
    el("request-form").addEventListener("submit", submitRequest);
    el("status-content").addEventListener("click", function (event) { var b = event.target.closest("[data-status-action]"); if (b) statusAction(b.dataset.statusAction); });
    el("refresh-mail").addEventListener("click", loadOutbox);
    el("code-button").addEventListener("click", async function () {
      try { var data = await post("/api/staff/code", {email: el("staff-email").value}); showFeedback("login-feedback", data.message); await loadMailCount(); }
      catch (error) { showFeedback("login-feedback", error.message, true); }
    });
    el("login-button").addEventListener("click", async function () {
      try { await post("/api/staff/login", {email: el("staff-email").value, code: el("staff-code").value}); await loadStaff(); }
      catch (error) { showFeedback("login-feedback", error.message, true); }
    });
    el("staff-requests").addEventListener("click", function (event) { var b = event.target.closest("[data-staff-action]"); if (b) staffAction(b.dataset.id, b.dataset.staffAction); });
    el("requests-tab").addEventListener("click", function () { el("requests-panel").classList.remove("hidden"); el("inventory-panel").classList.add("hidden"); el("requests-tab").classList.add("active"); el("inventory-tab").classList.remove("active"); });
    el("inventory-tab").addEventListener("click", function () { el("inventory-panel").classList.remove("hidden"); el("requests-panel").classList.add("hidden"); el("inventory-tab").classList.add("active"); el("requests-tab").classList.remove("active"); });
    el("sync-now").addEventListener("click", async function () {
      showFeedback("inventory-feedback", "Excel wordt gecontroleerd…");
      try { await post("/api/staff/sync-now", {}); showFeedback("inventory-feedback", "Nieuwe Excel-versie gepubliceerd."); await loadInventory(); await loadBootstrap(); }
      catch (error) { showFeedback("inventory-feedback", error.message, true); await loadInventory(); }
    });
    el("inventory-list").addEventListener("click", async function (event) {
      var b = event.target.closest("[data-unit-toggle]");
      if (!b) return;
      try { await post("/api/staff/unit-status", {id: Number(b.dataset.unitToggle), active: b.dataset.unitActive !== "1"}); await loadInventory(); await loadBootstrap(); }
      catch (error) { showFeedback("inventory-feedback", error.message, true); }
    });
  }

  async function start() {
    if (window.location.pathname === "/beheer") document.body.classList.add("admin-route");
    var now = new Date(); now.setDate(now.getDate() + 1); now.setHours(10, 0, 0, 0);
    el("start-input").value = dateInput(now);
    now.setDate(now.getDate() + 1);
    el("end-input").value = dateInput(now);
    wireEvents();
    try { await loadBootstrap(); await loadMailCount(); }
    catch (error) { showFeedback("request-feedback", "App kon niet laden: " + error.message, true); }
    var params = new URLSearchParams(window.location.search);
    var chosen = params.get("product");
    if (chosen && productById(chosen)) openProduct(chosen);
    if (params.has("verify")) {
      try { var result = await post("/api/verify", {token: params.get("verify")}); window.history.replaceState({}, "", "/"); window.alert(result.message + " De persoonlijke statuslink staat in het testpostvak."); showView("outbox"); }
      catch (error) { window.alert(error.message); showView("catalog"); }
    } else if (params.has("request")) { statusToken = params.get("request"); await showStatus(); }
    else if (window.location.pathname === "/beheer") showView("staff");
  }
  document.addEventListener("DOMContentLoaded", start);
})();
