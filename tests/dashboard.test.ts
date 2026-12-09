import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { UNIVERSE_TABLE } from "../src/config";
import { runOnce } from "../src/run";
import { buildState } from "../src/dashboard/state";
import { serveDashboard } from "../src/dashboard/server";
import { makeSlot } from "../src/slots";
import type { Broker } from "../src/types";
import { setup } from "./helpers";

const opts = { fake: true, redact: (t: string) => t };

describe("dashboard state", () => {
  test("autumn gap: market slots shown at their real Rome time, the US session an hour early", async () => {
    const t = setup();
    const s = await buildState(t.paths, t.broker, new Date("2026-10-27T13:00:00Z"), opts); // 14:00 Rome
    expect(s.day.market).toMatchObject({ openRome: "14:30", closeRome: "21:00" });
    expect(s.day.slots.map((x) => `${x.rome} ${x.status}`)).toEqual(["09:00 missed", "14:40 upcoming", "17:30 upcoming", "20:40 upcoming"]);
    expect(s.next.runId).toBe("2026-10-27-1540");
  });

  test("a slot already run early is done and not next; missed runs since the baton are listed", async () => {
    const t = setup();
    expect((await runOnce(makeSlot("2026-09-24", "09:00"), false, t.deps())).status).toBe("done");
    expect((await runOnce(makeSlot("2026-09-24", "18:30"), false, t.deps())).status).toBe("done");
    const s = await buildState(t.paths, t.broker, new Date("2026-09-24T13:00:00Z"), opts); // 15:00 Rome, before the opening
    expect(s.day.slots.map((x) => x.status)).toEqual(["done", "skipped", "done", "upcoming"]);
    expect(s.next.runId).toBe("2026-09-24-2140");

    const later = await buildState(t.paths, t.broker, new Date("2026-09-25T13:00:00Z"), opts); // next day, 15:00 Rome
    expect(later.missed.map((m) => m.runId)).toEqual(["2026-09-24-2140", "2026-09-25-0900"]);
    expect(later.runs.map((r) => r.runId)).toEqual(["2026-09-24-0900", "2026-09-24-1830"]);
  });

  test("weekend: no runs today, the next is Monday's briefing", async () => {
    const t = setup();
    const s = await buildState(t.paths, t.broker, new Date("2026-09-26T10:00:00Z"), opts);
    expect(s.day.weekday).toBe(false);
    expect(s.day.slots.every((x) => x.status === "off")).toBe(true);
    expect(s.next.runId).toBe("2026-09-28-0900");
  });

  test("a broker failure is reported in the block, redacted, and the rest still renders", async () => {
    const t = setup();
    const fail = async () => { throw new Error("network error with KEY123"); };
    const down = { getAccount: fail, getPositions: fail, getOrders: fail, getOpenOrders: fail, getClock: fail } as unknown as Broker;
    const s = await buildState(t.paths, down, new Date("2026-09-24T13:00:00Z"), { fake: false, redact: (x) => x.replace("KEY123", "***") });
    expect(s.broker).toEqual({ ok: false, error: "network error with ***" });
    expect(s.day.slots).toHaveLength(4);
  });

  test("rules carry the sector cap and the whole universe by sector; positions carry their sector", async () => {
    const t = setup({ seed: { cash: 90_000, positions: { TSLA: { qty: 10, avgEntryPrice: 300 }, ZZZZ: { qty: 1, avgEntryPrice: 10 } }, prices: { TSLA: 250, ZZZZ: 10, SPY: 500 } } });
    const s = await buildState(t.paths, t.broker, new Date("2026-09-24T13:00:00Z"), opts);
    expect(s.rules.maxSectorWeight).toBe(0.35);
    expect(s.rules.sectors.flatMap((x) => x.symbols)).toHaveLength(69);
    expect(s.rules.sectors.flatMap((x) => x.symbols)).toEqual(UNIVERSE_TABLE.map((e) => e.symbol));
    if (!s.broker.ok) throw new Error("broker should be ok");
    expect(s.broker.positions.length).toBe(2);
    expect(s.broker.positions.every((p) => typeof p.sector === "string" && p.sector.length > 0)).toBe(true);
    expect(s.broker.positions.find((p) => p.symbol === "ZZZZ")?.sector).toBe("other");
  });

  test("a corrupt history file is skipped", async () => {
    const t = setup();
    await runOnce(makeSlot("2026-09-24", "09:00"), false, t.deps());
    writeFileSync(join(t.paths.historyDir, "2026-09-24-1540.json"), "{ not json");
    const s = await buildState(t.paths, t.broker, new Date("2026-09-24T13:00:00Z"), opts);
    expect(s.runs.map((r) => r.runId)).toEqual(["2026-09-24-0900"]);
  });
});

describe("dashboard server", () => {
  test("viewers share one broker snapshot within the cache window", async () => {
    const t = setup();
    let calls = 0;
    const counting = new Proxy(t.broker, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop === "getAccount") return (...a: unknown[]) => (calls++, (v as Function).apply(target, a));
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as Broker;
    const server = serveDashboard({ paths: t.paths, staticDir: join(import.meta.dir, "..", "dashboard"), broker: counting, fake: true, port: 0, redact: (s) => s, cacheMs: 60_000 });
    try {
      const url = `http://${server.hostname}:${server.port}/api/state`;
      const res = await Promise.all(Array.from({ length: 20 }, () => fetch(url)));
      expect(res.every((r) => r.ok)).toBe(true);
      await fetch(url);
      expect(calls).toBe(1);
    } finally {
      server.stop(true);
    }
  });
});
