import { calendar } from "./calendar.js";
import { isCancelled, label, signal } from "./logic.js";
import { deliver } from "./push.js";

const HOUR = 3600000;
const CHECK = 4 * HOUR;
const lead = (source) => (source === "pfl" ? 5 * HOUR : 1.5 * HOUR);
const sourceOf = (event) => (event.sport === "mma" ? event.league.toLowerCase() : "editorial");
const startOf = (event) =>
  Math.min(...[event.date, ...event.fights.map((f) => f.date)].map(Date.parse).filter(Number.isFinite));
const underway = (event) => event.fights.some((f) => !isCancelled(f) && ["post", "in"].includes(f.state));

function firstCheck(event, now) {
  if (underway(event)) return now;
  return Math.max(now, Math.min(now + CHECK, startOf(event) - lead(sourceOf(event))));
}

// Never use an estimated fight time to fire an alarm. It only bounds retention.
export function makeWatch(input, events, now) {
  const { target, fight } = input;
  const id = crypto.randomUUID();
  const lang = input.lang === "en" ? "en" : "fr";
  if (fight === "test" && target.channel === "ios" && target.liveOnly === true) {
    return { id, target, lang, fight, source: "test", due: now + 20000, expires: now + 90000 };
  }
  const event = events.find((e) => e.fights.some((f) => f.id === fight));
  const bout = event?.fights.find((f) => f.id === fight);
  if (!bout?.est || event.stale || event.tracking !== "results" || signal(event, bout, now) !== "wait")
    return null;
  return {
    id,
    target,
    lang,
    fight,
    source: sourceOf(event),
    due: firstCheck(event, now),
    expires: Math.max(bout.est, now) + 12 * HOUR,
  };
}

export function pollAt(event, bout, now) {
  const earliest = firstCheck(event, now);
  if (earliest > now) return earliest;
  const preceding = event.fights
    .slice(0, event.fights.indexOf(bout))
    .filter((f) => f.state !== "post" && !isCancelled(f)).length;
  // Align all jobs to the same clock so following multiple fights on one
  // card still requires at most one scoreboard read per four-second cycle.
  const distant = !underway(event) && startOf(event) - now > 15 * 60000;
  const interval = distant ? 32000 : preceding <= 1 ? 4000 : preceding <= 3 ? 8000 : 16000;
  return now - (now % interval) + interval;
}

const titles = {
  next: ["Ton combat arrive", "Your fight is next"],
  live: ["Ton combat a commencé", "Your fight has started"],
  entering: ["Les combattants font leur entrée", "Walkouts have started"],
  cancel: ["Combat annulé", "Fight cancelled"],
  test: ["Test du réveil Ringside", "Ringside alarm test"],
};

// A single timer for all active subscriptions. One scoreboard read per league per
// tick, a single row per bout regardless of how many phones follow it.
export class FightWatch {
  constructor(ctx, env) {
    this.env = env;
    this.storage = ctx.storage;
    this.sql = this.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (
      job TEXT PRIMARY KEY, fight TEXT, source TEXT, due INTEGER, expires INTEGER)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS watches (
      receipt TEXT PRIMARY KEY, job TEXT REFERENCES jobs(job) ON DELETE CASCADE, lang TEXT, target TEXT)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS by_job ON watches(job)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS retries (
      receipt TEXT PRIMARY KEY REFERENCES watches(receipt) ON DELETE CASCADE, due INTEGER, attempt INTEGER)`);
  }

  async schedule() {
    const { due } = this.sql.exec("SELECT MIN(due) AS due FROM jobs").one();
    if (due == null) await this.storage.deleteAlarm();
    else await this.storage.setAlarm(due);
  }

  drop(receipt) {
    const removed = this.sql.exec("DELETE FROM watches WHERE receipt = ? RETURNING job", receipt).toArray();
    if (removed.length)
      this.sql.exec(
        "DELETE FROM jobs WHERE job = ? AND NOT EXISTS (SELECT 1 FROM watches WHERE job = jobs.job)",
        removed[0].job,
      );
  }

  async fetch(request) {
    const { id, fight, source, due, expires, target, lang } = await request.json();
    if (request.method === "DELETE") {
      this.drop(id);
    } else {
      // Each manual test starts its own countdown, even on two different phones.
      const job = source === "test" ? id : fight;
      this.sql.exec(
        `INSERT INTO jobs VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(job) DO UPDATE SET due = MIN(due, excluded.due), expires = MAX(expires, excluded.expires)`,
        job,
        fight,
        source,
        due,
        expires,
      );
      this.sql.exec("INSERT INTO watches VALUES (?, ?, ?, ?)", id, job, lang, JSON.stringify(target));
    }
    await this.schedule();
    return Response.json(request.method === "DELETE" ? { ok: true } : { id }, {
      status: request.method === "DELETE" ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  }

  async dispatch(row, action, body, send, now) {
    const { receipt, lang, fight } = row;
    const target = JSON.parse(row.target);
    const message = {
      id: fight,
      title: titles[action === "live" && row.entering ? "entering" : action][lang === "en" ? 1 : 0],
      body,
      action: action === "test" ? "next" : action,
      receipt,
    };
    try {
      const response = await send(this.env, target, message);
      // Remove successful deliveries and invalid device addresses only.
      const invalid =
        response.status === 410 ||
        response.status === 404 ||
        (response.status === 400 &&
          target.channel === "ios" &&
          ["BadDeviceToken", "DeviceTokenNotForTopic"].includes(
            (await response.json().catch(() => null))?.reason,
          ));
      if (!response.bodyUsed) await response.body?.cancel();
      if (response.ok || invalid) return this.drop(receipt);
      console.warn("Push refused", response.status);
    } catch {
      console.warn("Push unavailable");
    }
    // Do not let a group of unreachable phones block every other subscriber.
    // A cancellation can remove the watch while the network request is in flight.
    const wait = Math.min(action === "cancel" ? HOUR : 60000, 5000 * 2 ** Math.min(10, row.attempt || 0));
    this.sql.exec(
      `INSERT OR REPLACE INTO retries
      SELECT receipt, ?, ? FROM watches WHERE receipt = ?`,
      now + wait,
      (row.attempt || 0) + 1,
      receipt,
    );
  }

  async check(source, jobs, now, load, send, budget) {
    const test = source === "test";
    const league = source;
    // Recheck distant bouts against the full calendar to catch schedule changes.
    const liveWindow = jobs.every((j) => j.expires < now + 36 * HOUR);
    const { events } = test ? { events: [] } : await load(now, { fresh: true, league, liveWindow });
    const sending = [];
    for (const { job, fight, expires } of jobs) {
      const event = events.find((e) => e.fights.some((f) => f.id === fight));
      const bout = event?.fights.find((f) => f.id === fight);
      const action = test
        ? "test"
        : event?.tracking === "results" && !event.stale
          ? signal(event, bout, now)
          : "unknown";
      if (action === "over") {
        this.sql.exec("DELETE FROM jobs WHERE job = ?", job);
        continue;
      }
      let due;
      if (titles[action]) {
        const targets = this.sql
          .exec(
            `SELECT receipt, lang, target, attempt FROM watches LEFT JOIN retries USING(receipt)
                 WHERE job = ? AND (due IS NULL OR due <= ?) ORDER BY due LIMIT ?`,
            job,
            now,
            budget.left,
          )
          .toArray();
        budget.left -= targets.length;
        for (const row of targets)
          sending.push(
            this.dispatch(
              { ...row, fight, entering: bout?.entering },
              action,
              test ? "Ringside" : label(bout),
              send,
              now,
            ),
          );
        due = now + (budget.left === 0 ? 1000 : 5000);
        if (!targets.length && budget.left > 0) {
          due =
            this.sql
              .exec(
                `SELECT MIN(due) AS due FROM retries JOIN watches USING(receipt)
            WHERE job = ?`,
                job,
              )
              .one().due ?? due;
        }
      } else if (action === "wait") {
        due = pollAt(event, bout, now);
      } else {
        // A failed feed is never evidence of cancellation.
        due = now + (liveWindow ? 8000 : 15 * 60000);
      }
      this.sql.exec("UPDATE jobs SET due = MIN(?, expires) WHERE job = ?", due, job);
    }
    await Promise.all(sending);
  }

  async tick(now, load = calendar, send = deliver) {
    this.sql.exec("DELETE FROM jobs WHERE expires <= ?", now);
    const jobs = this.sql.exec("SELECT * FROM jobs WHERE due <= ? ORDER BY due", now).toArray();
    const budget = { left: 36 };
    const groups = Map.groupBy(jobs, (row) => row.source);
    await Promise.all(
      Array.from(groups, ([source, list]) => this.check(source, list, now, load, send, budget)),
    );
  }

  async alarm() {
    try {
      await this.tick(Date.now());
      await this.schedule();
    } catch {
      console.warn("Live check failed, retrying");
      await this.storage.setAlarm(Date.now() + 5000);
    }
  }
}
