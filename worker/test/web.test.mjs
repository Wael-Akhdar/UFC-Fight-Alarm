import { test } from "node:test";
import assert from "node:assert/strict";
import { canArm, headline, highlights, pollDelay, replaceLeague, search } from "../public/schedule.js";
import { alarm } from "../public/alarm.js";
import { label, signal } from "../src/logic.js";

function fixture() {
  const bout = (id, ...names) => ({ id, names, signal: "wait", state: "pre", date: "2027-01-17T01:00Z" });
  return [
    {
      name: "GLORY",
      league: "GLORY",
      sport: "kickboxing",
      tracking: "clock",
      fights: [bout("1", "Younes Smaili", "Anouar Afakir")],
    },
    {
      name: "UFC Dallas",
      city: "Dallas",
      league: "UFC",
      sport: "mma",
      tracking: "results",
      fights: [bout("2", "Daniel Rodriguez", "Roberto Soldić"), bout("3", "Yair Rodriguez", "Steve Garcia")],
    },
    {
      name: "UFC Sydney",
      city: "Sydney",
      league: "UFC",
      sport: "mma",
      tracking: "results",
      fights: [bout("4", "Quillan Salkilld", "Benoît Saint Denis")],
    },
  ];
}

test("web · le direct puis les combats suivis passent à la une, la grille reste chronologique", () => {
  const events = fixture();
  const [glory, dallas, sydney] = events;
  assert.equal(highlights(events)[0], dallas);
  assert.deepEqual(
    search(events, dallas, "all", "").map(({ event }) => event),
    [glory, sydney],
  );
  assert.equal(canArm(glory, headline(glory)), false);
  assert.equal(canArm(dallas, headline(dallas)), true);
  sydney.fights[0].signal = "live";
  assert.equal(highlights(events)[0], sydney);
  sydney.stale = true;
  assert.equal(highlights(events)[0], dallas);
  dallas.fights.at(-1).signal = "cancel";
  assert.equal(headline(dallas).id, "2");
  dallas.fights[0].signal = "over";
  assert.equal(highlights(events).includes(dallas), false);
});

test("web · la recherche trouve chaque duel, les accents et les sports", () => {
  const events = fixture();
  const find = (query, sport = "all") => search(events, events[1], sport, query).map(({ fight }) => fight.id);
  assert.deepEqual(find("rodríguez"), ["3", "2"]);
  assert.deepEqual(find("Dallas Daniel"), ["2"]);
  assert.deepEqual(find("Benoit saint-denis"), ["4"]);
  assert.deepEqual(find("Dallas", "boxing"), []);
  assert.deepEqual(find("", "mma"), ["3", "4"]);
  assert.deepEqual(find("UFC"), ["3", "4"]);
  events[0].fights[0].names = ["Jake Paul", "Cédric Doumbè"];
  assert.deepEqual(find("jack dombe"), ["1"]);
});

test("web · les données de secours remplacent la ligue périmée sans doublon", () => {
  const [glory, dallas, sydney] = fixture();
  const stale = { ...dallas, stale: true };
  assert.equal(canArm(stale, headline(stale)), false);
  const next = replaceLeague({ events: [glory, stale], missing: ["ufc", "pfl"] }, "ufc", [dallas, sydney]);
  assert.deepEqual(next.events, [glory, dallas, sydney]);
  assert.deepEqual(next.missing, ["pfl"]);
});

test("web · la fréquence respecte la durée restante du cache de l’API", () => {
  const delay = (age) =>
    pollDelay(new Headers({ "Cache-Control": "public, max-age=" + age + ", must-revalidate" }), {});
  assert.equal(delay(60), 60000);
  assert.equal(delay(4), 4000);
  assert.equal(delay(2), 2000);
  assert.equal(delay(0), 1000);
  const events = fixture();
  events[1].fights[0].signal = "live";
  assert.equal(pollDelay(new Headers(), { events, missing: [] }), 4000);
});

test("web · la sonnerie reste en boucle une seule fois, sans se fier à l’heure", async (t) => {
  // Small stand-ins for the dialog and speaker. The decision uses the real shared signal.
  const controls = {};
  const $ = (key) => (controls[key] ??= { focus() {}, removeAttribute() {} });
  const classes = new Set();
  const night = $("#night");
  night.showModal = () => {
    night.open = true;
  };
  night.close = () => {
    night.open = false;
  };
  night.classList = {
    add: (c) => classes.add(c),
    remove: (c) => classes.delete(c),
    contains: (c) => classes.has(c),
  };
  let speaker;
  const oldAudio = globalThis.Audio;
  const oldDocument = globalThis.document;
  globalThis.document = { addEventListener() {} };
  globalThis.Audio = class {
    constructor(src) {
      speaker = this;
      URL.revokeObjectURL(src);
    }
    starts = 0;
    async play() {
      this.playing = true;
      this.starts++;
    }
    pause() {
      this.playing = false;
    }
    setAttribute() {}
  };
  const events = fixture(),
    e = events[1],
    [previous, fight] = e.fights;
  const clock = alarm({
    $,
    label,
    signal,
    save() {},
    read: () => null,
    t: (s) => s.split("|")[0],
    time: () => "",
    toast() {},
    onChange() {},
    findEvent: () => e,
  });
  t.after(() => {
    if (clock.armed) $("#cancel").onclick();
    globalThis.Audio = oldAudio;
    globalThis.document = oldDocument;
  });
  const update = () => clock.update({ events, missing: [] });
  fight.est = Date.now() - 3600000;
  update();
  await clock.arm(fight);
  assert.equal(clock.armed, true);
  assert.equal(speaker.playing, false);
  previous.state = "in";
  update();
  assert.equal(speaker.playing, false);
  previous.state = "post";
  e.stale = true;
  update();
  assert.equal(speaker.playing, false);
  e.stale = false;
  e.tracking = "clock";
  update();
  assert.equal(speaker.playing, false);
  e.tracking = "results";
  update();
  update();
  assert.equal(speaker.playing, true);
  assert.equal(speaker.loop, true);
  assert.equal(speaker.starts, 2); // Audio unlock + one ring.
  $("#stop").onclick();
  assert.equal(clock.armed, false);
  assert.equal(speaker.playing, false);
  assert.equal(night.open, false);
  previous.state = "pre";
  await clock.arm(fight);
  fight.status = "STATUS_CANCELLED";
  update();
  assert.equal(clock.armed, false);
  assert.equal(speaker.playing, false);
  assert.ok(classes.has("finished"));
  $("#cancel").onclick();
  assert.equal(night.open, false);
});
