import type { Confidence, Decision, ProposedOrder } from "../types";

export const DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["orders", "reasoning", "planNext"],
  properties: {
    orders: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["symbol", "side", "qty", "why", "horizonDays", "invalidation", "confidence"],
        properties: {
          symbol: { type: "string" },
          side: { type: "string", enum: ["buy", "sell"] },
          qty: { type: "integer", minimum: 1 },
          why: { type: "string", description: "One sentence, in English: the edge this trade expects over the benchmark." },
          horizonDays: { type: "integer", minimum: 1, maximum: 365, description: "Trading days the bet needs to play out." },
          invalidation: { type: "string", description: "One sentence, in English: what would prove the thesis wrong." },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
        },
      },
    },
    reasoning: { type: "string", description: "3 to 5 sentences, in English." },
    planNext: { type: "string", description: "What the next run should check, in English." },
  },
} as const;

const CONFIDENCE = new Set<Confidence>(["low", "medium", "high"]);

/** The CLI enforces the schema too, but nothing from the model is trusted without a check here. */
export function parseDecision(raw: unknown): Decision {
  if (!raw || typeof raw !== "object") throw new Error("brain output is not an object");
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.orders)) throw new Error("brain output: orders must be an array");
  if (typeof r.reasoning !== "string" || !r.reasoning.trim()) throw new Error("brain output: reasoning missing");
  if (typeof r.planNext !== "string" || !r.planNext.trim()) throw new Error("brain output: planNext missing");
  const orders = r.orders.map((o, i): ProposedOrder => {
    const x = (o ?? {}) as Record<string, unknown>;
    if (typeof x.symbol !== "string") throw new Error(`brain output: orders[${i}].symbol not a string`);
    if (x.side !== "buy" && x.side !== "sell") throw new Error(`brain output: orders[${i}].side invalid`);
    if (typeof x.qty !== "number" || !Number.isFinite(x.qty)) throw new Error(`brain output: orders[${i}].qty not a number`);
    // Fractional or non-positive quantities are left for the cage to reject with a visible reason.
    const order: ProposedOrder = { symbol: x.symbol.trim().toUpperCase(), side: x.side, qty: x.qty, why: String(x.why ?? "").trim() };
    // The thesis is for scoring later; a missing or odd field is dropped, never a reason to fail the run.
    if (typeof x.horizonDays === "number" && Number.isFinite(x.horizonDays) && x.horizonDays > 0) order.horizonDays = Math.round(x.horizonDays);
    if (typeof x.invalidation === "string" && x.invalidation.trim()) order.invalidation = x.invalidation.trim();
    if (typeof x.confidence === "string" && CONFIDENCE.has(x.confidence as Confidence)) order.confidence = x.confidence as Confidence;
    return order;
  });
  const decision: Decision = { orders, reasoning: r.reasoning.trim(), planNext: r.planNext.trim() };
  return decision;
}
