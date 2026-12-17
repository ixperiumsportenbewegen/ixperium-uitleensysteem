/*
 * Datum- en tijdkiezer in de stijl van Outlook.
 * Elk <input type="datetime-local"> wordt automatisch vervangen door twee velden:
 *  - datum: klik opent een kalender, klik op een dag neemt hem over en sluit meteen.
 *    Typen kan ook: 16-12, 16/12/2026, 16 dec, vandaag, morgen, vrijdag.
 *  - tijd: lijst per kwartier (9:00-17:00), typen per minuut kan altijd: 10, 1030, 10.37, 14:05.
 * Het oorspronkelijke veld blijft bestaan als verborgen veld met dezelfde id/naam en
 * dezelfde waarde (JJJJ-MM-DDTUU:MM), dus bestaande code die .value leest of zet en
 * naar "change" luistert, werkt ongewijzigd.
 * Leners: weekend, gesloten dagen en dagen in het verleden zijn niet te kiezen; bij ophalen ook niets
 *   vroeger dan de voorbereidingstijd (public/pickup-rule.js).
 * Beheer: alles kiesbaar, gesloten dagen zijn wel gemarkeerd.
 * Verandert de ophaaldatum, dan schuift het inlevermoment mee (dezelfde duur), net als in Outlook.
 */
(function () {
  "use strict";
  var proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  var MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
  var DAYS = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
  var OPEN_FROM = 9 * 60, OPEN_TO = 17 * 60, STEP = 15;
  var open = null; // het picker-object waarvan nu een lijst of kalender openstaat

  function pad(n) { return String(n).padStart(2, "0"); }
  function key(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function fromKey(k) { var p = k.split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12); }
  function today() { var d = new Date(); d.setHours(12, 0, 0, 0); return d; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function timeText(min) { return Math.floor(min / 60) + ":" + pad(min % 60); }
  function toMin(t) { var p = t.split(":"); return Number(p[0]) * 60 + Number(p[1]); }
  function dateText(k) {
    if (!k) return "";
    return fromKey(k).toLocaleDateString("nl-NL", {weekday: "short", day: "numeric", month: "short", year: "numeric"}).replace(/\./g, "");
  }
  function durText(min) {
    if (min < 60) return min + " min";
    var h = min / 60;
    return (Number.isInteger(h) ? String(h) : String(Math.round(h * 100) / 100).replace(".", ",")) + " uur";
  }

  // ---- Invoer begrijpen -------------------------------------------------------
  function parseTime(text) {
    var s = String(text || "").trim().toLowerCase().replace(/\s*uur$/, "");
    if (!s) return "";
    var m = s.match(/^(\d{1,2})(?:\s*[:.,hu ]\s*(\d{1,2}))?$/) || s.match(/^(\d{1,2})(\d{2})$/);
    if (!m) return null;
    var h = Number(m[1]), min = m[2] == null ? 0 : Number(m[2]);
    if (m[2] != null && m[2].length === 1 && /[:.,]/.test(s)) min = min * 10; // 10.3 = 10:30
    if (h >= 1 && h <= 6 && m[2] == null && !/^0/.test(m[1])) h += 12; // "3" = 15:00 (binnen openingstijden)
    if (h > 23 || min > 59) return null;
    return pad(h) + ":" + pad(min);
  }
  function monthIndex(word) {
    if (!word) return -1;
    for (var i = 0; i < 12; i++) { if (MONTHS[i].indexOf(word) === 0 && word.length >= 3) return i; }
    if (word === "mrt") return 2;
    return -1;
  }
  function nearestYear(day, month) {
    var t = today(), best = null;
    [t.getFullYear() - 1, t.getFullYear(), t.getFullYear() + 1].forEach(function (y) {
      var d = new Date(y, month, day, 12);
      if (d.getMonth() !== month) return;
      if (!best || Math.abs(d - t) < Math.abs(best - t)) best = d;
    });
    return best;
  }
  function parseDate(text) {
    var s = String(text || "").trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");
    if (!s) return "";
    var t = today();
    if (s === "vandaag" || s === "nu") return key(t);
    if (s === "morgen") return key(addDays(t, 1));
    if (s === "overmorgen") return key(addDays(t, 2));
    if (s === "gisteren") return key(addDays(t, -1));
    var plus = s.match(/^\+\s*(\d{1,3})$/); if (plus) return key(addDays(t, Number(plus[1])));
    for (var w = 0; w < 7; w++) {
      if (s.length >= 2 && DAYS[w].indexOf(s) === 0) { var n = (w - t.getDay() + 7) % 7; return key(addDays(t, n)); }
    }
    s = s.replace(/^(ma|di|wo|do|vr|za|zo)[a-z]*,? /, ""); // "di 16 dec 2026"
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    var day, month, year;
    if (m) { year = Number(m[1]); month = Number(m[2]) - 1; day = Number(m[3]); }
    else if ((m = s.match(/^(\d{1,2})[-/ ](\d{1,2})(?:[-/ ](\d{2,4}))?$/))) { day = Number(m[1]); month = Number(m[2]) - 1; year = m[3] ? Number(m[3]) : null; }
    else if ((m = s.match(/^(\d{1,2}) ?([a-z]+)(?: (\d{2,4}))?$/))) { day = Number(m[1]); month = monthIndex(m[2]); year = m[3] ? Number(m[3]) : null; }
    else if ((m = s.match(/^(\d{1,2})$/))) { day = Number(m[1]); month = t.getMonth(); year = t.getFullYear(); if (day < t.getDate()) { month++; if (month > 11) { month = 0; year++; } } }
    else return null;
    if (month < 0 || month > 11 || day < 1 || day > 31) return null;
    var d;
    if (year == null) d = nearestYear(day, month);
    else { if (year < 100) year += 2000; d = new Date(year, month, day, 12); }
    if (!d || d.getMonth() !== month || d.getDate() !== day) return null;
    return key(d);
  }

  // ---- Eén datum+tijd-veld ----------------------------------------------------
  function Picker(input) {
    var self = this;
    this.input = input;
    this.staff = !!input.closest("#staff-view");
    var initial = input.value;
    input.type = "hidden";
    proto.set.call(input, initial);
    Object.defineProperty(input, "value", {
      configurable: true,
      get: function () { return proto.get.call(this); },
      set: function (v) { proto.set.call(this, v == null ? "" : String(v)); self.pendingDate = ""; self.pendingTime = ""; self.sync(); }
    });
    input._dtp = this;

    var wrap = document.createElement("span");
    wrap.className = "dtp";
    wrap.innerHTML =
      '<span class="dtp-field dtp-date-field"><input type="text" class="dtp-date" autocomplete="off" spellcheck="false" placeholder="Kies datum" aria-haspopup="dialog">' +
      '<button type="button" class="dtp-icon" tabindex="-1" aria-label="Kalender openen"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 2.5v4M13 2.5v4"/></svg></button></span>' +
      '<span class="dtp-field dtp-time-field"><input type="text" class="dtp-time" autocomplete="off" spellcheck="false" inputmode="numeric" placeholder="--:--" aria-haspopup="listbox" aria-label="Tijd">' +
      '<button type="button" class="dtp-icon dtp-caret" tabindex="-1" aria-label="Tijden tonen">▾</button></span>' +
      '<div class="dtp-pop dtp-cal hidden" role="dialog" aria-label="Kies een datum"></div>' +
      '<div class="dtp-pop dtp-list hidden" role="listbox" aria-label="Kies een tijd"></div>';
    input.insertAdjacentElement("afterend", wrap);
    this.wrap = wrap;
    this.dateEl = wrap.querySelector(".dtp-date");
    this.timeEl = wrap.querySelector(".dtp-time");
    this.cal = wrap.querySelector(".dtp-cal");
    this.list = wrap.querySelector(".dtp-list");
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) this.dateEl.setAttribute("inputmode", "none");

    // Klikken binnen de pop-ups mogen het label niet activeren en de focus niet stelen.
    [this.cal, this.list].forEach(function (pop) {
      pop.addEventListener("mousedown", function (e) { e.preventDefault(); });
      pop.addEventListener("click", function (e) { e.stopPropagation(); e.preventDefault(); });
    });
    wrap.querySelectorAll(".dtp-icon").forEach(function (b) { b.addEventListener("mousedown", function (e) { e.preventDefault(); }); });

    // Datum
    this.dateEl.addEventListener("click", function () { if (self.cal.classList.contains("hidden")) self.openCal(); });
    wrap.querySelector(".dtp-date-field .dtp-icon").addEventListener("click", function (e) {
      e.preventDefault(); e.stopPropagation(); self.dateEl.focus();
      if (self.cal.classList.contains("hidden")) self.openCal(); else self.close();
    });
    this.dateEl.addEventListener("keydown", function (e) { self.dateKey(e); });
    this.dateEl.addEventListener("blur", function () { self.commitDateText(); self.close(); });
    this.cal.addEventListener("click", function (e) {
      var nav = e.target.closest("[data-nav]");
      if (nav) { self.calMonth = addDays(new Date(self.calMonth.getFullYear(), self.calMonth.getMonth() + Number(nav.dataset.nav), 1, 12), 0); self.renderCal(); return; }
      if (e.target.closest("[data-today]")) { self.pickDate(key(today())); return; }
      var b = e.target.closest("[data-day]");
      if (b && !b.disabled) self.pickDate(b.dataset.day);
    });
    this.cal.addEventListener("mouseover", function (e) {
      var b = e.target.closest("[data-day]");
      if (b && self.isEnd()) self.markRange(b.dataset.day);
    });

    // Tijd
    this.timeEl.addEventListener("click", function () { if (self.list.classList.contains("hidden")) self.openList(); });
    wrap.querySelector(".dtp-caret").addEventListener("click", function (e) {
      e.preventDefault(); e.stopPropagation(); self.timeEl.focus();
      if (self.list.classList.contains("hidden")) self.openList(); else self.close();
    });
    this.timeEl.addEventListener("keydown", function (e) { self.timeKey(e); });
    this.timeEl.addEventListener("input", function () { self.highlightTyped(); });
    this.timeEl.addEventListener("blur", function () { self.commitTimeText(); self.close(); });
    this.list.addEventListener("click", function (e) {
      var b = e.target.closest("[data-time]");
      if (b && !b.disabled) { self.setParts(self.dateKey_(), b.dataset.time, true); self.close(); }
    });

    if (input.disabled) this.setDisabled(true);
    new MutationObserver(function () { self.setDisabled(input.disabled); }).observe(input, {attributes: true, attributeFilter: ["disabled"]});
    this.sync();
  }

  Picker.prototype.setDisabled = function (on) {
    this.dateEl.disabled = on; this.timeEl.disabled = on;
    this.wrap.classList.toggle("dtp-disabled", !!on);
    if (on) this.close();
  };
  Picker.prototype.dateKey_ = function () { return this.input.value ? this.input.value.slice(0, 10) : (this.pendingDate || ""); };
  Picker.prototype.timeVal = function () { return this.input.value ? this.input.value.slice(11, 16) : (this.pendingTime || ""); };
  Picker.prototype.sync = function () {
    var v = this.input.value;
    if (v) { this.pendingDate = ""; this.pendingTime = ""; }
    this.dateEl.value = dateText(this.dateKey_());
    var t = this.timeVal();
    this.timeEl.value = t ? timeText(toMin(t)) : "";
    this.wrap.classList.remove("dtp-invalid");
  };

  // Andere helft van het paar (ophalen <-> inleveren) in hetzelfde formulier of paneel.
  Picker.prototype.pair = function () {
    var box = this.input.form || this.input.closest(".period-panel, .catalog-period, form, .edit-form") || document;
    var all = Array.prototype.filter.call(box.querySelectorAll("input"), function (x) { return x._dtp; });
    if (all.length !== 2) return null;
    return all[0] === this.input ? {start: this, end: all[1]._dtp} : {start: all[0]._dtp, end: this};
  };
  Picker.prototype.isEnd = function () { var p = this.pair(); return !!p && p.end === this; };
  Picker.prototype.isStart = function () { var p = this.pair(); return !!p && p.start === this; };

  // Leners: vroegste ophaalmoment (public/pickup-rule.js), "" voor beheer of het inlevermoment.
  Picker.prototype.earliest_ = function () {
    return !this.staff && this.isStart() && window.ixperiumEarliestPickup ? window.ixperiumEarliestPickup() : "";
  };
  Picker.prototype.dayInfo = function (k) {
    var info = (window.ixperiumDayInfo && window.ixperiumDayInfo(k)) || {};
    var d = fromKey(k), wd = d.getDay();
    var weekend = wd === 0 || wd === 6;
    var closed = weekend || !!info.closed;
    var blocked = false;
    if (!this.staff) {
      if (closed || k < key(today())) blocked = true;
      if (this.isStart() && k < this.earliest_().slice(0, 10)) blocked = true;
      if (this.isEnd()) { var s = this.pair().start.dateKey_(); if (s && k < s) blocked = true; }
    }
    return {closed: closed, blocked: blocked, reason: info.reason || (weekend ? "Weekend: balie gesloten" : "")};
  };

  // Zet datum en/of tijd. user=true: door de gebruiker, dan "change" sturen en inleveren laten meeschuiven.
  Picker.prototype.setParts = function (dateK, time, user) {
    var before = this.input.value;
    var pairInfo = user && this.isStart() ? this.pair() : null;
    if (!dateK || !time) {
      if (before) proto.set.call(this.input, "");
      this.pendingDate = dateK; this.pendingTime = time;
      this.dateEl.value = dateText(dateK); this.timeEl.value = time ? timeText(toMin(time)) : "";
      if (before && user) this.fire();
      return;
    }
    proto.set.call(this.input, dateK + "T" + time);
    this.sync();
    if (user && before !== this.input.value) {
      if (pairInfo && before) {
        var end = pairInfo.end.input.value;
        if (end) {
          var delta = new Date(this.input.value) - new Date(before);
          var ne = new Date(new Date(end).getTime() + delta);
          while (ne.getDay() === 0 || ne.getDay() === 6) ne = addDays(ne, 1);
          var nv = key(ne) + "T" + pad(ne.getHours()) + ":" + pad(ne.getMinutes());
          if (nv !== end) { proto.set.call(pairInfo.end.input, nv); pairInfo.end.sync(); pairInfo.end.flash(); pairInfo.end.fire(); }
        }
      }
      this.fire();
    }
  };
  Picker.prototype.fire = function () {
    this.input.dispatchEvent(new Event("input", {bubbles: true}));
    this.input.dispatchEvent(new Event("change", {bubbles: true}));
  };
  Picker.prototype.flash = function () {
    var w = this.wrap; w.classList.remove("dtp-moved"); void w.offsetWidth; w.classList.add("dtp-moved");
  };
  Picker.prototype.invalid = function (field) {
    this.wrap.classList.add("dtp-invalid");
    field.setAttribute("aria-invalid", "true");
    var self = this;
    setTimeout(function () { field.removeAttribute("aria-invalid"); self.sync(); }, 1600);
  };
  Picker.prototype.defaultTime = function () {
    var p = this.pair();
    if (p && p.end === this && p.start.timeVal()) return p.start.timeVal();
    return "10:00";
  };

  Picker.prototype.pickDate = function (k) {
    var t = this.timeVal() || this.defaultTime();
    this.setParts(k, t, true);
    this.close();
    this.dateEl.focus();
  };
  Picker.prototype.commitDateText = function () {
    var txt = this.dateEl.value.trim();
    if (txt === dateText(this.dateKey_())) return;
    var k = parseDate(txt);
    if (k === null) return this.invalid(this.dateEl);
    if (k === "") return this.setParts("", this.timeVal(), true);
    this.setParts(k, this.timeVal() || this.defaultTime(), true);
  };
  Picker.prototype.commitTimeText = function () {
    var txt = this.timeEl.value.trim();
    var cur = this.timeVal();
    if (txt === (cur ? timeText(toMin(cur)) : "")) return;
    var t = parseTime(txt);
    if (t === null) return this.invalid(this.timeEl);
    if (t === "") { if (!this.input.value) return; return this.invalid(this.timeEl); }
    var d = this.dateKey_();
    if (!d) { this.pendingTime = t; this.timeEl.value = timeText(toMin(t)); return; }
    this.setParts(d, t, true);
  };

  // ---- Kalender ----------------------------------------------------------------
  Picker.prototype.openCal = function () {
    if (this.dateEl.disabled) return;
    if (open && open !== this) open.close();
    this.list.classList.add("hidden");
    var k = parseDate(this.dateEl.value) || this.dateKey_();
    if (!k && this.isEnd()) k = this.pair().start.dateKey_();
    var base = k ? fromKey(k) : today();
    this.calMonth = new Date(base.getFullYear(), base.getMonth(), 1, 12);
    this.focusDay = k || key(today());
    this.renderCal();
    this.cal.classList.remove("hidden");
    this.place(this.cal, this.dateEl);
    open = this;
  };
  Picker.prototype.renderCal = function () {
    var m = this.calMonth, first = new Date(m.getFullYear(), m.getMonth(), 1, 12);
    var start = addDays(first, -((first.getDay() + 6) % 7));
    var sel = this.dateKey_(), tk = key(today());
    var p = this.pair(), other = p ? (p.start === this ? p.end : p.start).dateKey_() : "";
    var lo = p ? (p.start === this ? sel : other) : "", hi = p ? (p.start === this ? other : sel) : "";
    var html = '<div class="dtp-head"><button type="button" data-nav="-1" aria-label="Vorige maand">‹</button><strong>' + MONTHS[m.getMonth()] + " " + m.getFullYear() +
      '</strong><button type="button" data-nav="1" aria-label="Volgende maand">›</button></div><div class="dtp-grid"><span>ma</span><span>di</span><span>wo</span><span>do</span><span>vr</span><span>za</span><span>zo</span>';
    for (var i = 0; i < 42; i++) {
      var d = addDays(start, i), k = key(d), info = this.dayInfo(k);
      var cls = ["dtp-day"];
      if (d.getMonth() !== m.getMonth()) cls.push("out");
      if (k === tk) cls.push("today");
      if (k === sel) cls.push("sel");
      if (other && k === other) cls.push("other");
      if (lo && hi && k > lo && k < hi) cls.push("range");
      if (info.closed) cls.push("closed");
      if (k === this.focusDay) cls.push("focus");
      html += '<button type="button" class="' + cls.join(" ") + '" data-day="' + k + '"' + (info.blocked ? " disabled" : "") +
        ' title="' + (info.reason ? info.reason.replace(/"/g, "&quot;") : "") + '">' + d.getDate() + "</button>";
    }
    html += '</div><div class="dtp-foot"><button type="button" data-today>Vandaag</button><small>' + (this.staff ? "Grijs = balie dicht" : "Ma t/m vr, 9.00-17.00 uur") + "</small></div>";
    this.cal.innerHTML = html;
  };
  Picker.prototype.markRange = function (hover) {
    var s = this.pair().start.dateKey_();
    this.cal.querySelectorAll("[data-day]").forEach(function (b) {
      b.classList.toggle("hover-range", !!s && b.dataset.day > s && b.dataset.day <= hover);
    });
  };
  Picker.prototype.dateKey = function (e) {
    var isOpen = !this.cal.classList.contains("hidden");
    if (e.key === "Escape") { if (isOpen) { e.preventDefault(); this.sync(); this.close(); } return; }
    if (e.key === "Enter") {
      e.preventDefault();
      if (isOpen && this.focusDay && parseDate(this.dateEl.value) === this.dateKey_()) {
        var b = this.cal.querySelector('[data-day="' + this.focusDay + '"]');
        if (!b || !b.disabled) this.pickDate(this.focusDay);
      } else { this.commitDateText(); this.close(); }
      return;
    }
    var step = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7}[e.key];
    if (step == null) return;
    if (!isOpen) { if (e.key === "ArrowDown" || e.altKey) { e.preventDefault(); this.openCal(); } return; }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && parseDate(this.dateEl.value) !== this.dateKey_()) return;
    e.preventDefault();
    var f = addDays(fromKey(this.focusDay || key(today())), step);
    this.focusDay = key(f);
    if (f.getMonth() !== this.calMonth.getMonth() || f.getFullYear() !== this.calMonth.getFullYear()) this.calMonth = new Date(f.getFullYear(), f.getMonth(), 1, 12);
    this.renderCal();
  };

  // ---- Tijdlijst ---------------------------------------------------------------
  Picker.prototype.openList = function () {
    if (this.timeEl.disabled) return;
    if (open && open !== this) open.close();
    this.cal.classList.add("hidden");
    var p = this.pair(), dur = null;
    if (p && p.end === this && p.start.input.value && p.start.dateKey_() === this.dateKey_()) dur = toMin(p.start.timeVal());
    var html = "", early = this.earliest_(), from = early && early.slice(0, 10) === this.dateKey_() ? toMin(early.slice(11, 16)) : 0;
    for (var m = OPEN_FROM; m <= OPEN_TO; m += STEP) {
      var t = pad(Math.floor(m / 60)) + ":" + pad(m % 60);
      var extra = dur != null && m > dur ? '<small>' + durText(m - dur) + "</small>" : "";
      html += '<button type="button" role="option" data-time="' + t + '"' + (m < from ? ' disabled title="Te kort van tevoren"' : "") + '>' + timeText(m) + extra + "</button>";
    }
    this.list.innerHTML = html;
    this.list.classList.remove("hidden");
    this.place(this.list, this.timeEl);
    open = this;
    this.highlightTyped(true);
  };
  Picker.prototype.highlightTyped = function (scroll) {
    if (this.list.classList.contains("hidden")) return;
    var t = parseTime(this.timeEl.value) || this.timeVal() || "10:00";
    var target = Math.round(toMin(t) / STEP) * STEP;
    target = Math.max(OPEN_FROM, Math.min(OPEN_TO, target));
    var exact = toMin(t);
    var best = null;
    this.list.querySelectorAll("[data-time]").forEach(function (b) {
      var mm = toMin(b.dataset.time);
      b.classList.toggle("sel", mm === exact);
      b.classList.remove("focus");
      if (mm === target) best = b;
    });
    if (best) { best.classList.add("focus"); if (scroll !== false) this.list.scrollTop = best.offsetTop - this.list.clientHeight / 2 + best.offsetHeight / 2; }
  };
  Picker.prototype.timeKey = function (e) {
    var isOpen = !this.list.classList.contains("hidden");
    if (e.key === "Escape") { if (isOpen) { e.preventDefault(); this.sync(); this.close(); } return; }
    if (e.key === "Enter") {
      e.preventDefault();
      var f = isOpen && this.list.querySelector(".focus.kbd");
      if (f) { this.setParts(this.dateKey_(), f.dataset.time, true); }
      else this.commitTimeText();
      this.close();
      return;
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (!isOpen) { this.openList(); return; }
    // Pijltjes: een kwartier vooruit of terug (eerst afronden op het kwartier).
    var cur = parseTime(this.timeEl.value) || this.timeVal() || "10:00";
    var min = toMin(cur), dir = e.key === "ArrowDown" ? 1 : -1;
    var next = min % STEP ? (dir > 0 ? Math.ceil(min / STEP) * STEP : Math.floor(min / STEP) * STEP) : min + dir * STEP;
    next = Math.max(0, Math.min(23 * 60 + 45, next));
    this.timeEl.value = timeText(next);
    this.highlightTyped();
    var fb = this.list.querySelector(".focus"); if (fb && toMin(fb.dataset.time) === next) fb.classList.add("kbd");
  };

  // ---- Openen, sluiten, plaatsen ----------------------------------------------
  Picker.prototype.place = function (pop, field) {
    pop.style.left = ""; pop.style.top = ""; pop.classList.remove("up");
    var f = field.parentNode.getBoundingClientRect(), w = this.wrap.getBoundingClientRect();
    var left = f.left - w.left;
    var pw = pop.offsetWidth;
    var maxLeft = document.documentElement.clientWidth - 8 - w.left - pw;
    pop.style.left = Math.max(-w.left + 8, Math.min(left, maxLeft)) + "px";
    pop.style.top = (f.bottom - w.top + 4) + "px";
    var below = window.innerHeight - f.bottom, ph = pop.offsetHeight;
    // Te weinig ruimte onder het veld? Eerst de pagina een stukje laten meescrollen (prettiger op telefoon).
    if (below < ph + 12 && window.innerHeight > ph + f.height + 40) {
      var need = Math.min(ph + 16 - below, f.top - 70);
      if (need > 0) { window.scrollBy(0, need); f = field.parentNode.getBoundingClientRect(); w = this.wrap.getBoundingClientRect(); pop.style.top = (f.bottom - w.top + 4) + "px"; below = window.innerHeight - f.bottom; }
    }
    if (below < ph + 12 && f.top > ph + 12) { pop.style.top = (f.top - w.top - ph - 4) + "px"; pop.classList.add("up"); }
  };
  Picker.prototype.close = function () {
    this.cal.classList.add("hidden"); this.list.classList.add("hidden");
    if (open === this) open = null;
  };

  document.addEventListener("mousedown", function (e) {
    if (open && !open.wrap.contains(e.target)) open.close();
  }, true);
  window.addEventListener("resize", function () { if (open) open.close(); });

  // ---- Automatisch toepassen op alle datetime-local-velden --------------------
  function enhance(root) {
    if (root.matches && root.matches('input[type="datetime-local"]')) { new Picker(root); return; }
    if (!root.querySelectorAll) return;
    root.querySelectorAll('input[type="datetime-local"]').forEach(function (i) { new Picker(i); });
  }
  function start() {
    enhance(document);
    new MutationObserver(function (records) {
      records.forEach(function (r) { r.addedNodes.forEach(function (n) { if (n.nodeType === 1) enhance(n); }); });
    }).observe(document.body, {childList: true, subtree: true});
  }
  window.ixperiumDateTime = {parseDate: parseDate, parseTime: parseTime};
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
