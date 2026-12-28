import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEvent, prepare } from "../src/logic.js";
import { pollAt } from "../src/watch.js";

// ESPN scoreboard order and ESPN Core competitions/{id}/plays wallclock offsets.
// Tuples: competition id, segment time, first walkout, first round, fight over.
// All offsets are seconds relative to the event start. These snapshots simulate
// immediate publication of the actions, not actual feed or APNs latency.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/ufc-timing.json", import.meta.url)));
const mark = (text) => ({ type: { text } });
for (const { event, start, bouts } of fixtures) {
  test(`replay ${event} · ${bouts.length} combats, aucun réveil avant l’entrée ou après le premier round`, () => {
    const base = Date.parse(start);
    const snapshot = (t) => {
      const competitions = bouts.map(([id, segment, walk, round, end]) => ({
        id,
        date: new Date(base + segment * 1000).toISOString(),
        status: { type: { state: "pre" } },
        details:
          t >= end
            ? [mark("Fight Over")]
            : t >= round
              ? [mark("Round Start")]
              : t >= walk
                ? [mark("Walkout")]
                : [mark("Fight Open")],
      }));
      return prepare(parseEvent({ id: event, date: start, competitions }), base + t * 1000);
    };
    for (const [id, , walk, round] of bouts) {
      const previous = snapshot(walk - 1);
      const waiting = previous.fights.find((f) => f.id === id);
      assert.equal(waiting.signal, "wait");
      const checkedAt = pollAt(previous, waiting, base + (walk - 1) * 1000);
      assert(checkedAt >= base + walk * 1000 && checkedAt < base + round * 1000);
      const onTime = snapshot((checkedAt - base) / 1000);
      const active = onTime.fights.filter((f) => ["live", "next"].includes(f.signal));
      assert.deepEqual(
        active.map((f) => f.id),
        [id],
      );
      assert.equal(active[0].entering, true);
    }
  });
}
