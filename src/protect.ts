import type { PlannedOrder } from "./lock";
import type { Logger } from "./log";
import { isWorkingStop, planStops, type StopDistance } from "./stops";
import { DuplicateOrderError, type BatonStop, type Broker, type BrokerOrder } from "./types";

const FINAL = new Set(["filled", "canceled", "expired", "rejected", "replaced", "done_for_day", "stopped", "suspended"]);
/** How long to wait for this run's market orders to fill before sizing the stops. */
const FILL_WAIT_MS = 20_000;
const usd = (x: number) => `$${x.toFixed(2)}`;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function stopOrderId(runId: string, symbol: string): string {
  return `${runId}-${symbol}-stop`;
}

/**
 * Cancels the working stops on a ticker so its shares can be sold, and says how many the
 * stops sold themselves in the meantime. Throws if Alpaca does not confirm the cancel.
 */
export async function releaseStops(broker: Broker, symbol: string, open: BrokerOrder[], log: Logger): Promise<number> {
  let soldByStop = 0;
  for (const o of open.filter((x) => x.symbol === symbol && isWorkingStop(x))) {
    const final = await broker.cancelOrder(o);
    soldByStop += final.filledQty;
    log.info(`cancelled stop ${o.clientOrderId} on ${symbol} before selling: ${final.status}, ${final.filledQty} filled`);
  }
  return soldByStop;
}

async function waitForFills(broker: Broker, ids: string[], log: Logger) {
  const deadline = Date.now() + FILL_WAIT_MS;
  let pending = ids;
  while (pending.length) {
    const states = await Promise.all(pending.map((id) => broker.getOrderByClientId(id)));
    pending = pending.filter((_, i) => states[i] && !FINAL.has(states[i]!.status));
    if (!pending.length) return;
    if (Date.now() > deadline) {
      log.warn(`not final after ${FILL_WAIT_MS / 1000}s: ${pending.join(", ")}; stops cover what is held now, the next run resizes them`);
      return;
    }
    await Bun.sleep(1000);
  }
}

/** A timeout says nothing about whether Alpaca kept the stop: ask it. Any doubt is resolved by the next run, which reads every open order. */
async function settleStop(broker: Broker, id: string, e: unknown): Promise<string> {
  if (e instanceof DuplicateOrderError) return "rejected by Alpaca as duplicate id, not resent";
  try {
    const found = await broker.getOrderByClientId(id);
    return found ? `placed (${found.status}), confirmed at Alpaca after a send error` : `FAILED: ${errMsg(e)}`;
  } catch (e2) {
    return `UNKNOWN: send failed (${errMsg(e)}) and Alpaca could not be checked (${errMsg(e2)})`;
  }
}

export interface ProtectDeps {
  broker: Broker;
  runId: string;
  distances: Record<string, StopDistance>;
  log: Logger;
  /** Called before anything is sent, so an interrupted run can be reconciled. */
  plan: (p: PlannedOrder) => void;
}

/**
 * Leaves every position with exactly one stop at Alpaca, covering all its shares, at the
 * planned price, and no stop on a ticker that is no longer held (it could open a short).
 */
export async function protectPositions(d: ProtectDeps, sentIds: string[]): Promise<{ stops: BatonStop[]; problems: string[] }> {
  const { broker, runId, log } = d;
  await waitForFills(broker, sentIds, log);
  const [positions, open] = await Promise.all([broker.getPositions(), broker.getOpenOrders()]);
  const stops: BatonStop[] = [];
  const problems: string[] = [];
  const working = (symbol: string) => open.filter((o) => o.symbol === symbol && isWorkingStop(o));

  for (const o of open.filter(isWorkingStop)) {
    if (positions.some((p) => p.symbol === o.symbol && p.qty > 0)) continue;
    const rec: BatonStop = { symbol: o.symbol, qty: o.qty, stopPrice: o.stopPrice!, basis: "no position left", outcome: "" };
    try {
      const final = await broker.cancelOrder(o);
      rec.outcome = `cancelled (${final.status})`;
    } catch (e) {
      rec.outcome = `FAILED to cancel: ${errMsg(e)}`;
      problems.push(`Stop ${o.clientOrderId} on ${o.symbol}, which is no longer held, could not be cancelled: ${errMsg(e)}`);
    }
    log.info(`stop ${o.symbol}: ${rec.outcome}`);
    stops.push(rec);
  }

  for (const plan of planStops(positions, open, d.distances)) {
    const id = stopOrderId(runId, plan.symbol);
    const rec: BatonStop = { ...plan, outcome: "" };
    stops.push(rec);
    const mine = working(plan.symbol);
    const price = positions.find((p) => p.symbol === plan.symbol)!.currentPrice;
    try {
      if (mine.length === 1 && mine[0]!.qty === plan.qty && mine[0]!.stopPrice! >= plan.stopPrice) {
        rec.outcome = "kept, already at Alpaca";
      } else if (plan.stopPrice >= price) {
        // Alpaca refuses a sell stop above the market. The cage sells it at the next run.
        rec.outcome = `not placed: ${usd(price)} is already at or below the stop`;
        problems.push(`${plan.symbol} at ${usd(price)} is already at or below its stop ${usd(plan.stopPrice)}; no stop placed, the next run's cage sells it.`);
      } else if (await broker.getOrderByClientId(id)) {
        rec.outcome = "already at Alpaca from this run id, not resent";
        log.warn(`${id} already exists at Alpaca: not resent`);
      } else if (mine.length === 1) {
        d.plan({ clientOrderId: id, symbol: plan.symbol, side: "sell", qty: plan.qty });
        await broker.replaceStop(mine[0]!, { qty: plan.qty, stopPrice: plan.stopPrice, clientOrderId: id });
        rec.outcome = `moved from ${mine[0]!.qty} at ${usd(mine[0]!.stopPrice!)}`;
      } else {
        for (const extra of mine) await broker.cancelOrder(extra);
        d.plan({ clientOrderId: id, symbol: plan.symbol, side: "sell", qty: plan.qty });
        await broker.submitOrder({ symbol: plan.symbol, side: "sell", qty: plan.qty, clientOrderId: id, stopPrice: plan.stopPrice });
        rec.outcome = mine.length ? `placed, replacing ${mine.length} stops` : "placed";
      }
    } catch (e) {
      rec.outcome = await settleStop(broker, id, e);
      if (!rec.outcome.startsWith("placed")) {
        problems.push(`Stop for ${plan.qty} ${plan.symbol} at ${usd(plan.stopPrice)} may not be in place: ${rec.outcome}`);
      }
    }
    log.info(`stop ${plan.symbol}: ${plan.qty} at ${usd(plan.stopPrice)}, ${plan.basis}: ${rec.outcome}`);
  }
  return { stops, problems };
}
