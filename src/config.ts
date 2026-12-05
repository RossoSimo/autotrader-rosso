import { join } from "node:path";

export const PAPER_BASE_URL = "https://paper-api.alpaca.markets/v2";
export const DATA_BASE_URL = "https://data.alpaca.markets/v2";
export const NEWS_BASE_URL = "https://data.alpaca.markets/v1beta1";

/**
 * The market sectors a ticker can belong to: the 11 GICS sectors plus `broad` (index ETFs),
 * `gold` and `bonds`. `other` is for a symbol outside the table (a held ticker the owner removed).
 */
export type Sector =
  | "broad" | "gold" | "bonds" | "technology" | "communication" | "consumer discretionary"
  | "consumer staples" | "health care" | "financials" | "energy" | "industrials" | "materials"
  | "utilities" | "real estate" | "other";

/** The tickers the bot may buy, each with its sector. Sector ETFs map to their own sector (XLK is technology). */
export const UNIVERSE_TABLE: readonly { symbol: string; sector: Sector }[] = [
  { symbol: "SPY", sector: "broad" },
  { symbol: "QQQ", sector: "broad" },
  { symbol: "IWM", sector: "broad" },
  { symbol: "GLD", sector: "gold" },
  { symbol: "TLT", sector: "bonds" },
  { symbol: "AAPL", sector: "technology" },
  { symbol: "MSFT", sector: "technology" },
  { symbol: "NVDA", sector: "technology" },
  { symbol: "AVGO", sector: "technology" },
  { symbol: "ORCL", sector: "technology" },
  { symbol: "CRM", sector: "technology" },
  { symbol: "AMD", sector: "technology" },
  { symbol: "ADBE", sector: "technology" },
  { symbol: "CSCO", sector: "technology" },
  { symbol: "ACN", sector: "technology" },
  { symbol: "IBM", sector: "technology" },
  { symbol: "QCOM", sector: "technology" },
  { symbol: "TXN", sector: "technology" },
  { symbol: "INTU", sector: "technology" },
  { symbol: "NOW", sector: "technology" },
  { symbol: "AMAT", sector: "technology" },
  { symbol: "MU", sector: "technology" },
  { symbol: "PLTR", sector: "technology" },
  { symbol: "XLK", sector: "technology" },
  { symbol: "GOOGL", sector: "communication" },
  { symbol: "META", sector: "communication" },
  { symbol: "NFLX", sector: "communication" },
  { symbol: "DIS", sector: "communication" },
  { symbol: "XLC", sector: "communication" },
  { symbol: "AMZN", sector: "consumer discretionary" },
  { symbol: "TSLA", sector: "consumer discretionary" },
  { symbol: "HD", sector: "consumer discretionary" },
  { symbol: "MCD", sector: "consumer discretionary" },
  { symbol: "UBER", sector: "consumer discretionary" },
  { symbol: "XLY", sector: "consumer discretionary" },
  { symbol: "COST", sector: "consumer staples" },
  { symbol: "WMT", sector: "consumer staples" },
  { symbol: "PG", sector: "consumer staples" },
  { symbol: "KO", sector: "consumer staples" },
  { symbol: "PEP", sector: "consumer staples" },
  { symbol: "PM", sector: "consumer staples" },
  { symbol: "XLP", sector: "consumer staples" },
  { symbol: "LLY", sector: "health care" },
  { symbol: "UNH", sector: "health care" },
  { symbol: "JNJ", sector: "health care" },
  { symbol: "ABBV", sector: "health care" },
  { symbol: "MRK", sector: "health care" },
  { symbol: "TMO", sector: "health care" },
  { symbol: "ABT", sector: "health care" },
  { symbol: "AMGN", sector: "health care" },
  { symbol: "ISRG", sector: "health care" },
  { symbol: "XLV", sector: "health care" },
  { symbol: "JPM", sector: "financials" },
  { symbol: "V", sector: "financials" },
  { symbol: "MA", sector: "financials" },
  { symbol: "BAC", sector: "financials" },
  { symbol: "WFC", sector: "financials" },
  { symbol: "GS", sector: "financials" },
  { symbol: "XLF", sector: "financials" },
  { symbol: "XOM", sector: "energy" },
  { symbol: "CVX", sector: "energy" },
  { symbol: "XLE", sector: "energy" },
  { symbol: "GE", sector: "industrials" },
  { symbol: "CAT", sector: "industrials" },
  { symbol: "XLI", sector: "industrials" },
  { symbol: "LIN", sector: "materials" },
  { symbol: "XLB", sector: "materials" },
  { symbol: "XLU", sector: "utilities" },
  { symbol: "XLRE", sector: "real estate" },
];
export const UNIVERSE: readonly string[] = UNIVERSE_TABLE.map((t) => t.symbol);
const SECTORS = new Map<string, Sector>(UNIVERSE_TABLE.map((t) => [t.symbol, t.sector]));
/** The sector of a ticker, or "other" when it is not in the universe table. */
export const sectorOf = (symbol: string): Sector => SECTORS.get(symbol) ?? "other";
/**
 * The index the bot has to beat, and the first trading day that counts: the bot's live start
 * (the October runs were setup and testing). Both lines start from the close of the day before.
 */
export const BENCHMARK = "SPY";
export const BENCHMARK_START = "2026-11-30";
/** Most tickers held at once. */
export const MAX_TICKERS = 8;
/** Most a single ticker may weigh, as a share of equity. */
export const MAX_WEIGHT = 0.15;
/** Most one sector may weigh, as a share of equity. */
export const MAX_SECTOR_WEIGHT = 0.35;
/** A buy may lose at most this share of equity if its stop fills; bigger buys are trimmed. */
export const MAX_RISK_PER_TRADE = 0.01;
/** Once the day's P&L (equity vs last close) is at or below minus this, no new buys until tomorrow. */
export const MAX_DAILY_LOSS = 0.03;
/** Orders (stops excluded) one calendar day may carry; past it only sells go through. */
export const MAX_TRADES_PER_DAY = 10;
/** How many top-scored tickers the screen puts on the shortlist (held tickers come on top of these). */
export const SHORTLIST_SIZE = 15;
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
/** Daily bars fetched for the signals (a year of trading days and a margin); the stops use the last few. */
export const SIGNAL_DAYS = 260;
/** Headlines on the universe given to the brain: the last NEWS_HOURS, newest first, at most NEWS_MAX_ITEMS. */
export const NEWS_HOURS = 24;
export const NEWS_MAX_ITEMS = 30;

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
