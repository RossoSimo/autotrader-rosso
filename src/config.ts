import { join } from "node:path";

export const PAPER_BASE_URL = "https://paper-api.alpaca.markets/v2";
export const DATA_BASE_URL = "https://data.alpaca.markets/v2";
export const NEWS_BASE_URL = "https://data.alpaca.markets/v1beta1";

export const UNIVERSE = ["SPY", "QQQ", "IWM", "AAPL", "MSFT", "NVDA", "GLD", "TLT", "TSLA"] as const;
/**
 * The index the bot has to beat, and the first trading day that counts: the bot's live start
 * (the October runs were setup and testing). Both lines start from the close of the day before.
 */
export const BENCHMARK = "SPY";
export const BENCHMARK_START = "2026-11-30";
export const MAX_TICKERS = 5;
/**
 * Share of equity each ticker may reach. The benchmark has no cap: holding the index is the
 * neutral position, not a bet. Other funds may lean further than single stocks.
 */
export const MAX_WEIGHTS: Record<(typeof UNIVERSE)[number], number> = {
  SPY: 1,
  QQQ: 0.4,
  IWM: 0.25,
  GLD: 0.25,
  TLT: 0.25,
  AAPL: 0.2,
  MSFT: 0.2,
  NVDA: 0.2,
  TSLA: 0.2,
};
export function maxWeightOf(symbol: string): number {
  return MAX_WEIGHTS[symbol as keyof typeof MAX_WEIGHTS] ?? 0;
}
/** New buys are accepted only at these runs; the others may only sell. One allocation decision a day. */
export const BUY_SLOTS: readonly SlotName[] = ["opening"];
/**
 * Cash sweep: at a buy run, cash above max(the brain's cashTargetPct, CASH_BUFFER) of equity is put
 * into the benchmark, if that is at least SWEEP_MIN of equity. Idle cash is a bet against the index.
 */
export const CASH_BUFFER = 0.02;
export const SWEEP_MIN = 0.01;
/** A buy may lose at most this share of equity if its stop fills; bigger buys are trimmed. */
export const MAX_RISK_PER_TRADE = 0.01;
/** Once the day's P&L (equity vs last close) is at or below minus this, no new buys until tomorrow. */
export const MAX_DAILY_LOSS = 0.03;
/** Orders (stops excluded) one calendar day may carry; past it only sells go through. */
export const MAX_TRADES_PER_DAY = 6;
/**
 * Stop loss, sized per ticker from its volatility: entry price minus STOP_ATR_MULT times the
 * average true range of the last STOP_ATR_DAYS daily bars, kept between STOP_MIN and STOP_MAX
 * below the entry. Without enough bars the stop falls back to STOP_FALLBACK below the entry.
 */
export const STOP_ATR_DAYS = 14;
export const STOP_ATR_MULT = 3;
export const STOP_MIN = 0.04;
export const STOP_MAX = 0.15;
export const STOP_FALLBACK = 0.03;
/**
 * The benchmark's stop is a fixed crash backstop, not a volatility stop: a tight stop on the index
 * is hit by ordinary swings and turns into selling low and buying back higher.
 */
export const BENCHMARK_STOP = 0.15;
/** Daily bars fetched for the signals (a year of trading days and a margin); the stops use the last few. */
export const SIGNAL_DAYS = 260;
/** Headlines on the universe given to the brain: the last NEWS_HOURS, newest first, at most NEWS_MAX_ITEMS. */
export const NEWS_HOURS = 24;
export const NEWS_MAX_ITEMS = 20;

export type SlotName = "briefing" | "opening" | "mid-session" | "closing";
/**
 * `time` is the slot's label (its usual Rome time; it names run ids and --slot).
 * The slot actually fires at `at` in `zone`: market slots follow New York, because Italy
 * and the US change clocks on different dates and the market then shifts by an hour in Rome.
 */
export const SLOTS: { time: string; name: SlotName; zone: string; at: string }[] = [
  { time: "09:00", name: "briefing", zone: "Europe/Rome", at: "09:00" },
  { time: "15:40", name: "opening", zone: "America/New_York", at: "09:40" },
  { time: "18:30", name: "mid-session", zone: "America/New_York", at: "12:30" },
  { time: "21:40", name: "closing", zone: "America/New_York", at: "15:40" },
];

/** The scheduler only fires a slot this many minutes after its time; later it counts as missed. */
export const SCHEDULE_GRACE_MINUTES = 30;
/** A lock older than this is considered dead even if its pid looks alive (pids get reused). */
export const LOCK_STALE_MINUTES = 15;
export const BRAIN_TIMEOUT_MS = 180_000;

export interface Paths {
  stateDir: string;
  logsDir: string;
  baton: string;
  lock: string;
  historyDir: string;
  fakeBroker: string;
}

export function makePaths(root: string): Paths {
  const stateDir = join(root, "state");
  return {
    stateDir,
    logsDir: join(root, "logs"),
    baton: join(stateDir, "baton.json"),
    lock: join(stateDir, "run.lock"),
    historyDir: join(stateDir, "history"),
    fakeBroker: join(stateDir, "fake-broker.json"),
  };
}

const URL_ENV_VARS = ["APCA_API_BASE_URL", "ALPACA_BASE_URL", "ALPACA_ENDPOINT"];

/** Refuses to start if anyone tried to point the program at a non-paper endpoint. */
export function assertPaperOnly(configuredUrls: (string | undefined)[], env: Record<string, string | undefined> = process.env) {
  const candidates = [...configuredUrls, ...URL_ENV_VARS.map((k) => env[k])];
  for (const url of candidates) {
    if (url === undefined || url === "") continue;
    if (url.replace(/\/+$/, "") !== PAPER_BASE_URL) {
      throw new Error(`Refusing to start: endpoint "${url}" is not the paper endpoint ${PAPER_BASE_URL}`);
    }
  }
}
