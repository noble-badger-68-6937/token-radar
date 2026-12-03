// Token Radar, model radar-2: who the board ranks, and in what order.
//
// The board is two halves. The watchlist is the floor: every slug on
// it is ranked, whatever the early rule would say about it. The early
// radar is everything else worth finding: every other rankable
// pre-token protocol below the watchlist floor, taken by TVL. Both
// halves are scored the same way, sorted by implied value, and numbered
// 1..n, so the board answers one question: which pre-token protocol is
// worth farming next.
//
// A protocol is rankable when it records no token (no market cap, no
// CoinGecko id, no symbol) AND it is not a wrapped, staked or bridged
// product of a token that already trades. That second half is the house
// rule, applied to the early rows too: exclude the Bridge / Canonical
// Bridge / Liquid Staking / Liquid Restaking / Restaked BTC / CEX
// categories, names ending in a version marker, names carrying a whole
// word wrapped / staked / staking, and names beginning with an exchange
// name. No protocol name is ever special-cased: the same predicate
// scores every row, and the reason a protocol is left out is recorded
// beside the predicate so a reader can see why.

import type { BoardRow, Snapshot, SnapshotProtocol } from './model.ts';
import type { ModelConstants } from './model.ts';
import type { ScoreBreakdown } from './weights.ts';
import { scoreProtocol } from './weights.ts';

/** Why a protocol cannot be ranked, or null when it can be. */
export type Rankability =
  | 'has-token'
  | 'excluded-category'
  | 'versioned-name'
  | 'wrapped-or-staked-name'
  | 'exchange-name';

/** Categories that mark a wrapped, staked or bridged product of a token that already trades. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** A name ending in a release marker is a pool of another protocol, not a protocol of its own. */
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking anywhere in the name. */
const WRAPPED_OR_STAKED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Exchange names a protocol name must not begin with. */
const EXCHANGE_NAME_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

/** Whether a protocol records no token at all. */
export function isPreTokenProtocol(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Why a protocol cannot be ranked, or null when it can: the first
 * rule it fails, in the order the house rule states them, so the
 * reason is stable and a reader can reproduce it.
 */
export function rankabilityReason(p: SnapshotProtocol): Rankability | null {
  if (!isPreTokenProtocol(p)) return 'has-token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return 'excluded-category';
  if (VERSION_MARKER.test(p.name)) return 'versioned-name';
  if (WRAPPED_OR_STAKED_WORD.test(p.name)) return 'wrapped-or-staked-name';
  if (EXCHANGE_NAME_PREFIXES.some((x) => p.name.startsWith(x))) return 'exchange-name';
  return null;
}

/** Whether a protocol is one the board may rank. */
export function isRankableProtocol(p: SnapshotProtocol): boolean {
  return rankabilityReason(p) === null;
}

/**
 * How many protocols each rankability rule leaves out of a list, and
 * how many it keeps: a census of the filter, for a log line.
 */
export function rankabilityCensus(protocols: SnapshotProtocol[]): Record<string, number> {
  const census: Record<string, number> = { rankable: 0 };
  for (const p of protocols) {
    const reason = rankabilityReason(p) ?? 'rankable';
    census[reason] = (census[reason] ?? 0) + 1;
  }
  return census;
}

/** A protocol with its score attached, before ranks are assigned. */
export interface ScoredProtocol {
  protocol: SnapshotProtocol;
  score: ScoreBreakdown;
}

/** The board's candidates, split the way the board is built. */
export interface BoardCandidates {
  /** Every watchlist slug the snapshot carries, in watchlist order. */
  watchlist: SnapshotProtocol[];
  /** Every other rankable protocol below the floor, by TVL. */
  early: SnapshotProtocol[];
  /** Both halves together, watchlist first, each slug once. */
  chosen: SnapshotProtocol[];
}

/**
 * Collect the board's candidates from a snapshot: the watchlist is
 * the floor and is taken whole, then the early radar fills the rest
 * with rankable pre-token protocols below the floor, richest first.
 * A watchlist row is never replaced by an early one.
 */
export function collectCandidates(snapshot: Snapshot): BoardCandidates {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist: SnapshotProtocol[] = [];
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p === undefined) continue;
    watchlist.push(p);
    chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankableProtocol(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || slugCompare(a.slug, b.slug));
  for (const p of early) chosen.set(p.slug, p);
  return { watchlist, early, chosen: [...chosen.values()] };
}

/** Score every candidate under `model`, in candidate order. */
export function scoreCandidates(
  candidates: SnapshotProtocol[],
  asOf: string,
  model: ModelConstants,
): ScoredProtocol[] {
  return candidates.map((protocol) => ({ protocol, score: scoreProtocol(protocol, asOf, model) }));
}

/** Two slugs in dictionary order: -1, 0 or 1, for a stable tie-break. */
export function slugCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Two protocols by TVL, richest first, slug breaking the tie. */
export function compareByTvl(a: SnapshotProtocol, b: SnapshotProtocol): number {
  return b.tvl_usd - a.tvl_usd || slugCompare(a.slug, b.slug);
}

/**
 * Two scored protocols in board order: the higher implied value
 * first, the slug breaking an exact tie so the order is stable.
 */
export function compareScored(a: ScoredProtocol, b: ScoredProtocol): number {
  return b.score.implied - a.score.implied || slugCompare(a.protocol.slug, b.protocol.slug);
}

/** A scored protocol with its rank on the board. */
export interface RankedProtocol extends ScoredProtocol {
  rank: number;
}

/**
 * Sort scored protocols into board order and number them 1..n.
 * The sort is total: no two rows share a rank, and equal implied
 * values fall back to the slug so a rerun writes the same board.
 */
export function rankScored(scored: ScoredProtocol[]): RankedProtocol[] {
  return [...scored].sort(compareScored).map((s, i) => ({ ...s, rank: i + 1 }));
}

/** The watchlist slugs missing from a set of board slugs. */
export function missingWatchlistSlugs(
  boardSlugs: Iterable<string>,
  watchlist: string[],
): string[] {
  const have = new Set(boardSlugs);
  return watchlist.filter((s) => !have.has(s));
}

/** How much of the watchlist a board covers. */
export interface WatchlistCoverage {
  covered: number;
  total: number;
  missing: string[];
  fraction: number;
}

/** The watchlist's coverage by a board's slugs, as counts and a share. */
export function watchlistCoverage(
  boardSlugs: Iterable<string>,
  watchlist: string[],
): WatchlistCoverage {
  const missing = missingWatchlistSlugs(boardSlugs, watchlist);
  const total = watchlist.length;
  const covered = total - missing.length;
  return { covered, total, missing, fraction: total === 0 ? 1 : covered / total };
}

/**
 * Why a board's ranks and order fail the gate, or null: ranks 1..n
 * once each, implied value never rising as rank ascends, and more
 * than one distinct value, so the board is a ranking and not a list.
 * The messages match the ones the gate's own check prints.
 */
export function validateBoardOrder(
  rows: Pick<BoardRow, 'rank' | 'slug' | 'implied_value_usd'>[],
): string | null {
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (
    rows.length >= 2 &&
    rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd
  ) {
    return (
      `all ${rows.length} rows share the same implied value ` +
      `$${rows[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`
    );
  }
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
  }
  return null;
}
