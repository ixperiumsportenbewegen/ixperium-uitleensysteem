/*
 * Voorbereidingstijd voor leners (zelfde regel als earliestPickup in lib/index.js).
 * Op beheerdagen (ma, di, do) tussen 9.00 en 16.00 uur aangevraagd: ophalen vanaf 1 uur later.
 * Anders (na 16.00 uur, op wo/vr of in het weekend): vanaf 10.00 uur op de eerstvolgende beheerdag.
 * Hele sluitingsdagen (window.ixperiumDayInfo) slaan we over. Beheer heeft geen minimum.
 * window.ixperiumEarliestPickup() geeft "JJJJ-MM-DDTUU:MM" in Nederlandse tijd, afgerond op een kwartier.
 */
(function () {
  "use strict";
  var STAFF_DAYS = [1, 2, 4], SAME_DAY_UNTIL = 16 * 60, LEAD = 60, NEXT_DAY_AT = 10 * 60, STEP = 15;
  var IDX = {Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6};
  function pad(n) { return String(n).padStart(2, "0"); }
  function parts(date) {
    var p = {};
    new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Amsterdam", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"})
      .formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
    return {day: p.year + "-" + p.month + "-" + p.day, weekday: IDX[p.weekday], minutes: Number(p.hour) * 60 + Number(p.minute)};
  }
  function plus(day, n) { var d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function stamp(day, min) { return day + "T" + pad(Math.floor(min / 60)) + ":" + pad(min % 60); }
  function closed(day) { var info = window.ixperiumDayInfo && window.ixperiumDayInfo(day); return !!(info && info.closed); }
  window.ixperiumEarliestPickup = function (now) {
    var p = parts(now ? new Date(now) : new Date());
    if (STAFF_DAYS.indexOf(p.weekday) !== -1 && p.minutes < SAME_DAY_UNTIL) {
      return stamp(p.day, Math.ceil((Math.max(p.minutes, 9 * 60) + LEAD) / STEP) * STEP);
    }
    var d = p.day;
    for (var i = 0; i < 60; i++) {
      d = plus(d, 1);
      if (STAFF_DAYS.indexOf(new Date(d + "T12:00:00Z").getUTCDay()) !== -1 && !closed(d)) return stamp(d, NEXT_DAY_AT);
    }
    return stamp(plus(p.day, 1), NEXT_DAY_AT);
  };
  window.ixperiumPickupText = "We hebben even tijd nodig om je materiaal klaar te leggen.";
})();
