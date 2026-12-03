// Token Radar, model radar-2: the scoring weights.
//
// One protocol in, one implied value out. The value is a claim about what
// the protocol's token would be worth if it launched against the record
// it has today: TVL is scale, seven-day growth is momentum, age with no
// token is maturity, and chain count is reach. Every factor comes from
// the snapshot's own figures; no protocol name is ever special-cased,
// and no single factor may run away with the board, so growth is clamped
// and maturity and chain reach are both capped.
//
// The four factors, for a protocol with TVL `tvl`, seven-day change
// `change`, age `age` days and `chains` chains:
//
//   base      = tvl x base_multiple
//   growth    = clamp(change, growth_floor, growth_cap)
//   growth    multiplier = 1 + (growth / 100) x growth_weight
//   maturity  multiplier = maturity_floor
//                        + min(age, maturity_days) / maturity_days x maturity_range
//   chain     multiplier = 1 + min(chains - 1, chain_bonus_cap) x chain_bonus
//   implied   = max(1, round(base x growth x maturity x chain))
//
// A protocol whose listing date is unknown is scored as if it were
// `unknown_age_days` old: seasoned enough to have earned some maturity,
// young enough not to top the scale. A protocol with no reported
// seven-day change is scored as flat. The snapshot's largest seven-day
// move is over +4,000%, which is why growth is clamped: one week must
// never carry the whole board.

import type { ModelConstants, SnapshotProtocol } from './model.ts';

/** One protocol's whole score: the value and every factor behind it. */
export interface ScoreBreakdown {
  /** The implied value in whole dollars, at least 1. */
  implied: number;
  /** TVL times the model's base multiple, before any multiplier. */
  base: number;
  /** The seven-day change the model used, clamped to the model's window. */
  growthPct: number;
  /** The growth multiplier: 1 plus the clamped change, weighted. */
  growthMult: number;
  /** The maturity multiplier: the floor plus the aged share of the range. */
  maturityMult: number;
  /** The chain-reach multiplier: 1 plus the capped per-chain bonus. */
  chainMult: number;
  /** The protocol's age in whole days, or null when it is unknown. */
  age: number | null;
}

const DAY_MS = 86_400_000;

/** `value` when it is a finite number, else `fallback`. */
export function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** `value` held inside [`lo`, `hi`]. */
export function clampNumber(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/**
 * A protocol's age in whole days, from its listing date to the
 * snapshot's date, both read at UTC midnight; null when the listing
 * date is absent or unparseable, and never negative.
 */
export function protocolAgeDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const snapshotDay = Date.parse(`${asOf}T00:00:00Z`);
  const listedDay = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(snapshotDay) || !Number.isFinite(listedDay)) return null;
  return Math.max(0, Math.floor((snapshotDay - listedDay) / DAY_MS));
}

/**
 * The seven-day change the model scores: the reported move when there
 * is one, flat when there is none, held inside the model's window.
 */
export function clampedGrowthPct(change7d: number | null, model: ModelConstants): number {
  const reported = finiteOr(change7d, 0);
  return clampNumber(reported, model.growth_floor, model.growth_cap);
}

/** The growth multiplier for a clamped seven-day change in per cent. */
export function growthMultiplier(growthPct: number, model: ModelConstants): number {
  return 1 + (growthPct / 100) * model.growth_weight;
}

/**
 * The age the model scores: the protocol's own age, or the model's
 * unknown-age stand-in when the listing date is missing.
 */
export function effectiveAgeDays(age: number | null, model: ModelConstants): number {
  return age ?? model.unknown_age_days;
}

/**
 * The maturity multiplier for an age in days: the floor, plus the
 * share of the range the age has earned, capped at the model's horizon.
 */
export function maturityMultiplier(ageDays: number, model: ModelConstants): number {
  const aged = clampNumber(Math.max(ageDays, 0), 0, model.maturity_days);
  return model.maturity_floor + (aged / model.maturity_days) * model.maturity_range;
}

/**
 * The chain-reach multiplier for a chain count: one bonus per extra
 * chain, capped, because a protocol live on more chains has more
 * users to hand a token to.
 */
export function chainMultiplier(chainCount: number, model: ModelConstants): number {
  const extra = clampNumber(chainCount - 1, 0, model.chain_bonus_cap);
  return 1 + extra * model.chain_bonus;
}

/** The base value: a protocol's TVL times the model's base multiple. */
export function baseValue(tvlUsd: number, model: ModelConstants): number {
  return tvlUsd * model.base_multiple;
}

/** `value` rounded to `places` decimal places. */
export function roundTo(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

/**
 * Score one protocol under `model`: every factor in turn, then the
 * implied value, the base times all four multipliers, at least $1.
 */
export function scoreProtocol(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): ScoreBreakdown {
  const age = protocolAgeDays(asOf, protocol.listed_at);
  const growthPct = clampedGrowthPct(protocol.change_7d, model);
  const growthMult = growthMultiplier(growthPct, model);
  const maturityMult = maturityMultiplier(effectiveAgeDays(age, model), model);
  const chainMult = chainMultiplier(protocol.chains.length, model);
  const base = baseValue(protocol.tvl_usd, model);
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult));
  return { implied, base, growthPct, growthMult, maturityMult, chainMult, age };
}

/**
 * What is wrong with a model's constants, if anything: every value
 * the scoring math needs to stay sane, named one per line.
 */
export function validateModel(model: ModelConstants): string[] {
  const problems: string[] = [];
  if (!(model.base_multiple > 0)) problems.push('base_multiple must be positive');
  if (!(model.growth_weight >= 0)) problems.push('growth_weight must not be negative');
  if (!(model.growth_floor <= model.growth_cap)) problems.push('growth_floor must not exceed growth_cap');
  if (!(model.maturity_floor >= 0)) problems.push('maturity_floor must not be negative');
  if (!(model.maturity_range >= 0)) problems.push('maturity_range must not be negative');
  if (!(model.maturity_days > 0)) problems.push('maturity_days must be positive');
  if (!(model.unknown_age_days >= 0)) problems.push('unknown_age_days must not be negative');
  if (!(model.chain_bonus >= 0)) problems.push('chain_bonus must not be negative');
  if (!(model.chain_bonus_cap >= 0)) problems.push('chain_bonus_cap must not be negative');
  return problems;
}

/** One line naming the model, for a log line or a dashboard footnote. */
export function modelSummary(model: ModelConstants): string {
  return (
    `model: base ${model.base_multiple}x TVL, ` +
    `growth ${model.growth_floor}%..${model.growth_cap}% at weight ${model.growth_weight}, ` +
    `maturity ${model.maturity_floor}..${model.maturity_floor + model.maturity_range} over ${model.maturity_days} days, ` +
    `chain +${model.chain_bonus} to ${model.chain_bonus_cap} extra chains`
  );
}

/** A short label for a growth per cent, for a detail view. */
export function growthLabel(growthPct: number): string {
  if (growthPct >= 50) return 'surging';
  if (growthPct > 0) return 'growing';
  if (growthPct === 0) return 'flat';
  if (growthPct > -20) return 'cooling';
  return 'shrinking';
}

/** A short label for an age in days, for a detail view. */
export function ageLabel(age: number | null): string {
  if (age === null) return 'age unknown';
  if (age < 90) return 'young';
  if (age < 365) return 'seasoned';
  if (age < 1460) return 'established';
  return 'veteran';
}
