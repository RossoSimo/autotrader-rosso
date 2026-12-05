import { readBaton, writeBaton } from "./baton";
import { describeBenchmark, loadBenchmark, type Benchmark } from "./benchmark";
import { applyCage } from "./cage";
import { BENCHMARK, NEWS_HOURS, NEWS_MAX_ITEMS, SIGNAL_DAYS, UNIVERSE, type Paths } from "./config";
import { acquireLock, reconcile, releaseLock, updateLock, type LockData } from "./lock";
import type { Logger } from "./log";
import { protectPositions, releaseStops } from "./protect";
import { buildPrompt } from "./prompt";
import { dayPnl, formatAlert, formatReport } from "./report";
import { missedSlots, nextSlot, romeFireTime } from "./slots";
import { buildScorecard, type Scorecard } from "./scorecard";
import { screen } from "./screen";
import { computeSignals } from "./signals";
import { planStops, stopDistance, type StopDistance } from "./stops";
import {
  DuplicateOrderError,
  type Account,
  type Bar,
  type Baton,
  type BatonOrder,
  type BatonStop,
  type Brain,
  type Broker,
  type BrokerOrder,
  type Clock,
  type Decision,
  type NewsItem,
  type Notifier,
  type Position,
  type Slot,
} from "./types";

export interface RunDeps {
  paths: Paths;
  broker: Broker;
  brain: Brain;
  notifier: Notifier;
  log: Logger;
  now: () => Date;
  /** Test seam: lets a test kill the run right after an order went out. */
  afterSubmit?: (order: BrokerOrder) => void | Promise<void>;
}

export type RunResult =
  | { status: "done"; baton: Baton; alerts: string[] }
  | { status: "skipped"; reason: string }
  | { status: "locked"; reason: string };

export function clientOrderId(runId: string, symbol: string, side: string): string {
  return `${runId}-${symbol}-${side}`;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runOnce(slot: Slot, force: boolean, d: RunDeps): Promise<RunResult> {
  const { paths, broker, brain, notifier, log } = d;
  const runId = slot.runId;
  const alerts: string[] = [];
  const alert = async (lines: string[]) => {
    alerts.push(...lines);
    for (const l of lines) log.warn(`ALERT ${l}`);
    if (!(await notifier.send(formatAlert(runId, lines)))) log.warn("alert could not be delivered to Telegram");
  };

  log.info(`run ${runId} (${slot.name}) starting${force ? " with --force" : ""}`);

  const early = readBaton(paths.baton);
  if (!force && early.kind === "ok" && early.baton.runId >= runId) {
    const reason = `baton already covers run ${early.baton.runId}; use --force to redo ${runId}`;
    log.info(`skipped: ${reason}`);
    return { status: "skipped", reason };
  }

  // Step 1: lock, reconciling first if the previous run died halfway.
  const lock: LockData = { runId, pid: process.pid, startedAt: d.now().toISOString(), planned: [] };
  const acquired = acquireLock(paths.lock, lock, d.now());
  if (!acquired.ok) {
    log.warn(`not starting: ${acquired.reason}`);
    await alert([`Run not started: ${acquired.reason}.`]);
    return { status: "locked", reason: acquired.reason };
  }
  if (acquired.previous) {
    let lines: string[];
    try {
      lines = await reconcile(broker, acquired.previous);
    } catch (e) {
      lines = ["Previous run was interrupted, and reconciliation with Alpaca failed: " + errMsg(e)];
    }
    await alert(lines);
  }

  // Step 2: baton.
  const read = readBaton(paths.baton);
  const baton = read.kind === "ok" ? read.baton : null;
  let batonNote = "No previous baton: this is the first run.";
  if (read.kind === "corrupt") {
    batonNote = "The previous baton was corrupted and has been ignored.";
    await alert([`Baton is corrupted (${read.error}); treating it as no baton and relying on Alpaca only.`]);
  } else if (baton) {
    batonNote = `Previous run ${baton.runId}.`;
    const missed = missedSlots(baton.runId, runId);
    if (missed.length) {
      const shown = missed.slice(0, 12).map((s) => `${s.date} ${romeFireTime(s)} ${s.name}`);
      if (missed.length > 12) shown.push(`...and ${missed.length - 12} more`);
      await alert([
        `Missed ${missed.length} scheduled run(s) since ${baton.runId} (machine off or offline). They will not be run late:`,
        ...shown,
      ]);
    }
  }

  // Step 3: the truth about the money.
  let account: Account, positions: Position[], recentOrders: BrokerOrder[], openOrders: BrokerOrder[], clock: Clock;
  try {
    [account, positions, recentOrders, openOrders, clock] = await Promise.all([
      broker.getAccount(),
      broker.getPositions(),
      broker.getOrders(new Date(d.now().getTime() - 48 * 3600_000)),
      broker.getOpenOrders(),
      broker.getClock(),
    ]);
  } catch (e) {
    await alert([`Broker error, no decision taken: ${errMsg(e)}`]);
    const failed: Decision = {
      orders: [],
      reasoning: `The run could not read the account from Alpaca (${errMsg(e)}). No decision was taken and no order was sent.`,
      planNext: baton?.planNext ?? "Read the account from Alpaca; the previous run could not reach it.",
    };
    return finish(slot, d, failed, [], [], null, alerts, false, [], baton?.brainDownSince);
  }
  log.info(`account equity ${account.equity} cash ${account.cash}; ${positions.length} positions; market ${clock.isOpen ? "open" : "closed"}`);
  const heldSymbols = positions.filter((p) => p.qty > 0).map((p) => p.symbol);
  const watched = [...new Set([...UNIVERSE, ...heldSymbols])];
  let prices: Record<string, number> = {};
  try {
    prices = await broker.getLatestPrices(watched);
  } catch (e) {
    log.warn(`could not fetch prices (${errMsg(e)}); buys without a known price will be rejected`);
  }
  let bars: Record<string, Bar[]> = {};
  try {
    bars = await broker.getDailyBars(watched, SIGNAL_DAYS);
  } catch (e) {
    log.warn(`could not fetch daily bars (${errMsg(e)}); stops use the fallback distance and the brain gets no signals`);
  }
  const distances: Record<string, StopDistance> = Object.fromEntries(watched.map((s) => [s, stopDistance(bars[s])]));
  const signals = Object.keys(bars).length ? computeSignals(bars, UNIVERSE) : null;
  const screened = signals ? screen(signals.tickers, prices, heldSymbols) : null;
  const newsSymbols = screened ? screened.shortlist.map((e) => e.symbol) : [...new Set([...heldSymbols, "SPY", "QQQ"])];
  let news: NewsItem[] | null = null;
  try {
    // Nothing to ask about (no shortlist): an empty symbol list would be a request for all news.
    if (!newsSymbols.length) news = [];
    else news = await broker.getNews(newsSymbols, new Date(d.now().getTime() - NEWS_HOURS * 3600_000), NEWS_MAX_ITEMS);
    log.info(`${news.length} headline(s) in the last ${NEWS_HOURS}h`);
  } catch (e) {
    log.warn(`could not fetch news (${errMsg(e)}); the brain decides without headlines`);
  }
  let benchmark: Benchmark | null = null;
  try {
    benchmark = await loadBenchmark(broker, d.now(), { equity: account.equity, price: prices[BENCHMARK] });
    if (benchmark) log.info(`benchmark ${describeBenchmark(benchmark)}`);
  } catch (e) {
    log.warn(`could not compute the benchmark (${errMsg(e)}); the brain decides without it`);
  }
  let scorecard: Scorecard | null = null;
  try {
    scorecard = buildScorecard(paths.historyDir, prices, BENCHMARK);
  } catch (e) {
    log.warn(`could not build the scorecard of past decisions (${errMsg(e)})`);
  }
  const stopPlans = planStops(positions, openOrders, distances);

  // Step 4: the brain.
  let decision: Decision;
  // Stays set while the brain keeps failing, so a long outage is called out instead of drowning in routine alerts.
  let brainDownSince: string | undefined = baton?.brainDownSince ?? runId;
  try {
    decision = await brain.decide(buildPrompt({ slot, now: d.now(), baton, batonNote, alerts, account, positions, recentOrders, clock, prices, distances, stopPlans, news, benchmark, signals, screened, scorecard }));
    log.info(`brain proposed ${decision.orders.length} order(s): ${JSON.stringify(decision.orders)}`);
    brainDownSince = undefined;
  } catch (e) {
    const lines = [`Brain error: ${errMsg(e)}. Proceeding with no proposed orders; cage rules (stop loss) still apply.`];
    if (baton?.brainDownSince) {
      lines.push(
        `🛑 The brain has failed at every run since ${baton.brainDownSince}: no decisions are being made and only the stops manage the account. Fix it before the next run.`,
      );
    }
    await alert(lines);
    decision = {
      orders: [],
      reasoning: `The brain failed (${errMsg(e)}), so no discretionary order was considered. Only the cage's automatic rules were applied.`,
      planNext: baton?.planNext ?? "Re-assess the account; the brain failed in the previous run.",
    };
  }

  // Step 5: the cage.
  const stopPrices = Object.fromEntries(stopPlans.map((p) => [p.symbol, p.stopPrice]));
  const cage = applyCage({
    proposed: decision.orders, runId, slotName: slot.name, marketOpen: clock.isOpen, account, positions, recentOrders, prices,
    stops: stopPrices, distances: Object.fromEntries(Object.entries(distances).map(([sym, x]) => [sym, x.distance])),
  });
  const rejected = cage.rejected.map((r) => ({ symbol: r.order.symbol, side: r.order.side, qty: r.order.qty, reason: r.reason }));
  for (const r of rejected) log.warn(`REJECTED ${r.side} ${r.qty} ${r.symbol}: ${r.reason}`);

  // Step 6: submit with deterministic ids.
  const submitted: BatonOrder[] = [];
  let unresolved = false;
  for (const o of cage.admitted) {
    const id = clientOrderId(runId, o.symbol, o.side);
    const rec: BatonOrder = {
      clientOrderId: id, symbol: o.symbol, side: o.side, qty: o.qty, why: o.why, outcome: "",
      ...(prices[o.symbol] ? { price: prices[o.symbol] } : {}),
      ...(o.forced ? { forced: true } : {}),
      ...(o.horizonDays ? { horizonDays: o.horizonDays } : {}),
      ...(o.invalidation ? { invalidation: o.invalidation } : {}),
      ...(o.confidence ? { confidence: o.confidence } : {}),
    };
    submitted.push(rec);
    let placed: BrokerOrder | undefined;
    try {
      const existing = await broker.getOrderByClientId(id);
      if (existing) {
        rec.outcome = `already at Alpaca (${existing.status}), not resent`;
        log.warn(`${id} already exists at Alpaca with status ${existing.status}: not resent`);
        continue;
      }
      if (o.side === "sell") {
        // A working stop holds the shares: Alpaca refuses the sell until the stop is cancelled.
        let soldByStop: number;
        try {
          soldByStop = await releaseStops(broker, o.symbol, openOrders, log);
        } catch (e) {
          rec.outcome = `FAILED, not sent: the stop at Alpaca could not be cancelled (${errMsg(e)})`;
          await alert([`Could not cancel the stop on ${o.symbol} before selling, so ${id} was not sent: ${errMsg(e)}`]);
          continue;
        }
        if (soldByStop) {
          const left = (await broker.getPositions()).find((p) => p.symbol === o.symbol)?.qty ?? 0;
          if (left <= 0) {
            rec.outcome = `not sent: the stop at Alpaca already sold ${soldByStop}`;
            log.warn(`${id}: ${rec.outcome}`);
            continue;
          }
          rec.qty = o.qty = Math.min(o.qty, left);
        }
      }
      lock.planned.push({ clientOrderId: id, symbol: o.symbol, side: o.side, qty: o.qty });
      updateLock(paths.lock, lock);
      placed = await broker.submitOrder({ symbol: o.symbol, side: o.side, qty: o.qty, clientOrderId: id });
      rec.outcome = `submitted (${placed.status})`;
      log.info(`SUBMITTED ${id} ${o.side} ${o.qty} ${o.symbol}${o.forced ? " [forced stop loss]" : ""}: ${placed.status}`);
    } catch (e) {
      if (e instanceof DuplicateOrderError) {
        rec.outcome = "rejected by Alpaca as duplicate id, not resent";
        log.warn(`${id}: ${e.message}`);
      } else if (!lock.planned.some((p) => p.clientOrderId === id)) {
        rec.outcome = `FAILED at broker, not sent: ${errMsg(e)}`;
        await alert([`Broker error before sending ${id} (it was not sent): ${errMsg(e)}`]);
      } else {
        // A timeout or 5xx says nothing about whether Alpaca kept the order: ask it.
        rec.outcome = await settleAfterError(broker, id, e, log);
        if (rec.outcome.startsWith("UNKNOWN")) unresolved = true;
        await alert([`Broker error sending ${id}: ${errMsg(e)}. Outcome: ${rec.outcome}`]);
      }
    }
    if (placed) await d.afterSubmit?.(placed);
  }

  let stops: BatonStop[] = [];
  if (cage.tradingAllowed) {
    try {
      const sentIds = submitted.filter((s) => s.outcome.startsWith("submitted")).map((s) => s.clientOrderId);
      const plan = (p: (typeof lock.planned)[number]) => {
        lock.planned.push(p);
        updateLock(paths.lock, lock);
      };
      const protectedRun = await protectPositions({ broker, runId, distances, log, plan }, sentIds);
      stops = protectedRun.stops;
      if (protectedRun.problems.length) await alert(protectedRun.problems);
    } catch (e) {
      await alert([`Could not check the stops at Alpaca: ${errMsg(e)}. Positions may be unprotected until the next run.`]);
    }
  }

  let after: Account = account;
  try {
    after = await broker.getAccount();
  } catch (e) {
    log.warn(`could not refresh account after orders: ${errMsg(e)}`);
  }
  const held = positions.map((p) => `${p.qty} ${p.symbol}`);
  if (unresolved) await alert(["Some order outcomes are UNKNOWN: the lock is kept so the next run reconciles them with Alpaca."]);
  return finish(slot, d, decision, submitted, rejected, { account: after, positions: held, benchmark, benchmarkPrice: prices[BENCHMARK] }, alerts, unresolved, stops, brainDownSince, screened?.shortlist.map((e) => e.symbol));
}

async function settleAfterError(broker: Broker, id: string, e: unknown, log: Logger): Promise<string> {
  try {
    const found = await broker.getOrderByClientId(id);
    if (found) {
      log.warn(`${id}: send reported "${errMsg(e)}" but Alpaca has the order (${found.status})`);
      return `submitted (${found.status}), confirmed at Alpaca after a send error`;
    }
    return `FAILED at broker: ${errMsg(e)}; checked afterwards, the order is not at Alpaca`;
  } catch (e2) {
    return `UNKNOWN: send failed (${errMsg(e)}) and Alpaca could not be checked (${errMsg(e2)})`;
  }
}

async function finish(
  slot: Slot,
  d: RunDeps,
  decision: Decision,
  submitted: BatonOrder[],
  rejected: Baton["ordersRejected"],
  snap: { account: Account; positions: string[]; benchmark?: Benchmark | null; benchmarkPrice?: number } | null,
  alerts: string[],
  keepLock = false,
  stops: BatonStop[] = [],
  brainDownSince?: string,
  shortlist?: string[],
): Promise<RunResult> {
  const sent = submitted.filter((s) => s.outcome.startsWith("submitted")).length;
  const baton: Baton = {
    version: 1,
    runId: slot.runId,
    slotName: slot.name,
    finishedAt: d.now().toISOString(),
    summary:
      `${slot.name} run ${slot.runId}: ${sent} order(s) sent, ${submitted.length - sent} not sent or already present, ` +
      `${rejected.length} rejected by the cage, ${alerts.length} alert line(s).`,
    reasoning: decision.reasoning,
    planNext: decision.planNext,
    ordersSubmitted: submitted,
    ordersRejected: rejected,
    stops,
    alerts,
    ...(snap?.benchmarkPrice ? { benchmarkPrice: snap.benchmarkPrice } : {}),
    ...(brainDownSince ? { brainDownSince } : {}),
    ...(shortlist ? { shortlist } : {}),
    account: snap
      ? { equity: snap.account.equity, cash: snap.account.cash, dayPnl: dayPnl(snap.account), positions: snap.positions }
      : { equity: 0, cash: 0, dayPnl: 0, positions: ["unknown: broker unavailable"] },
  };

  // Step 7: baton, atomically.
  writeBaton(d.paths.baton, d.paths.historyDir, baton);
  d.log.info(`baton written: ${baton.summary}`);

  // Step 8: report, then release.
  const report = formatReport({ slot, submitted, rejected, stops, reasoning: decision.reasoning, account: snap?.account ?? null, benchmark: snap?.benchmark ?? null, shortlist, next: nextSlot(slot) });
  if (!(await d.notifier.send(report))) d.log.warn("end-of-run report could not be delivered to Telegram");
  if (keepLock) d.log.warn("lock kept on purpose: the next run will reconcile the UNKNOWN orders");
  else releaseLock(d.paths.lock);
  d.log.info(`run ${slot.runId} finished`);
  return { status: "done", baton, alerts };
}
