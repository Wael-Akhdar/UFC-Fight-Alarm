const date = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
export function calendarFile(fight, lang = "fr") {
  const name = fight.names
    .join(" vs ")
    .replace(/([\\;,])/g, "\\$1")
    .replace(/[\r\n]+/g, " ");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Ringside//Combat//FR",
    "BEGIN:VEVENT",
    "UID:" + fight.id + "@ringside",
    "DTSTAMP:" + date(Date.now()),
    "DTSTART:" + date(fight.est),
    "DURATION:PT1H",
    "SUMMARY:" + name,
    "DESCRIPTION:" +
      (lang === "fr"
        ? "Horaire estimé. Vérifie la carte avant le combat."
        : "Estimated time. Check the card before the fight."),
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:-PT10M",
    "DESCRIPTION:" + name,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
