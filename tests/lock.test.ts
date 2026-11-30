import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock, type LockData } from "../src/lock";

async function deadPid(): Promise<number> {
  const p = Bun.spawn(["bun", "-e", "0"]);
  await p.exited;
  return p.pid;
}

const mine = (runId = "2026-09-24-1540"): LockData => ({ runId, pid: process.pid, startedAt: new Date().toISOString(), planned: [] });

async function withDeadLock() {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const path = join(dir, "run.lock");
  writeFileSync(path, JSON.stringify({ runId: "2026-09-24-0900", pid: await deadPid(), startedAt: new Date().toISOString(), planned: [] }));
  return path;
}

describe("taking over a dead run's lock", () => {
  test("a dead lock is replaced, the previous run is reported, and no takeover folder is left", async () => {
    const path = await withDeadLock();
    const r = acquireLock(path, mine(), new Date());
    expect(r.ok && r.previous && r.previous !== "unreadable" && r.previous.runId).toBe("2026-09-24-0900");
    expect(JSON.parse(readFileSync(path, "utf8")).runId).toBe("2026-09-24-1540");
    expect(existsSync(`${path}.takeover`)).toBe(false);
  });

  test("while another run is mid-takeover, the lock is refused and left alone", async () => {
    const path = await withDeadLock();
    const before = readFileSync(path, "utf8");
    mkdirSync(`${path}.takeover`);
    const r = acquireLock(path, mine(), new Date());
    expect(r.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("a takeover abandoned by a crashed run does not block forever", async () => {
    const path = await withDeadLock();
    mkdirSync(`${path}.takeover`);
    const old = new Date(Date.now() - 5 * 60_000);
    utimesSync(`${path}.takeover`, old, old);
    expect(acquireLock(path, mine(), new Date()).ok).toBe(true);
  });
});
