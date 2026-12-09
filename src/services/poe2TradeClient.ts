/**
 * Client for the Path of Exile 2 trade API (https://www.pathofexile.com/api/trade2).
 *
 * - Anonymous: search, fetch and the data endpoints need no session.
 * - Rate limits come from the server's own X-Rate-Limit-* headers, tracked per
 *   policy (search and fetch are limited separately). Until a policy's first
 *   response is seen, conservative defaults apply.
 * - Data endpoints (leagues, stats, filters) are cached; searches briefly.
 */

const BASE = "https://www.pathofexile.com/api/trade2";
export const TRADE_SITE = "https://www.pathofexile.com/trade2/search/poe2";

// GGG asks API clients to identify themselves. Keep it generic: no account or
// contact details go to the remote service unless the user sets them.
const USER_AGENT = process.env.POE_TRADE_USER_AGENT || "pob-2-mcp/0.1 (MCP server for Path of Building PoE2)";

interface Rule { max: number; period: number; penalty: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One rate-limit policy (e.g. search or fetch), fed by the server's headers. */
class RatePolicy {
  private rules: Rule[];
  private hits: number[] = [];
  private blockedUntil = 0;

  constructor(defaults: Rule[]) {
    this.rules = defaults;
  }

  async acquire(): Promise<void> {
    for (;;) {
      const now = Date.now();
      if (now < this.blockedUntil) {
        await sleep(this.blockedUntil - now);
        continue;
      }
      const longest = Math.max(...this.rules.map((r) => r.period)) * 1000;
      this.hits = this.hits.filter((t) => now - t < longest);
      let waitMs = 0;
      for (const rule of this.rules) {
        const windowMs = rule.period * 1000;
        const inWindow = this.hits.filter((t) => now - t < windowMs);
        // One request of headroom: the server counts requests we can't see.
        if (inWindow.length >= Math.max(1, rule.max - 1)) {
          waitMs = Math.max(waitMs, inWindow[0] + windowMs - now + 50);
        }
      }
      if (waitMs <= 0) break;
      await sleep(waitMs);
    }
    this.hits.push(Date.now());
  }

  update(headers: Headers): void {
    const rulesHeader = headers.get("x-rate-limit-ip");
    const stateHeader = headers.get("x-rate-limit-ip-state");
    if (rulesHeader) {
      const parsed = rulesHeader.split(",").map((r) => {
        const [max, period, penalty] = r.split(":").map(Number);
        return { max, period, penalty };
      }).filter((r) => r.max > 0 && r.period > 0);
      if (parsed.length) this.rules = parsed;
    }
    if (stateHeader) {
      for (const s of stateHeader.split(",")) {
        const [, , restricted] = s.split(":").map(Number);
        if (restricted > 0) this.blockedUntil = Math.max(this.blockedUntil, Date.now() + restricted * 1000);
      }
    }
  }

  block(seconds: number): void {
    this.blockedUntil = Math.max(this.blockedUntil, Date.now() + seconds * 1000);
  }
}

export interface TradeStatEntry { id: string; text: string; type: string; group: string }
export interface TradeOption { id: string | null; text: string }
export interface TradeSearchResult { id: string; total: number; result: string[]; complexity?: number }
export interface TradeListing {
  id: string;
  listing: {
    indexed?: string;
    price?: { type?: string; amount?: number; currency?: string };
    account?: { name?: string; online?: unknown };
  };
  item: Record<string, unknown> & {
    name?: string; typeLine?: string; baseType?: string; ilvl?: number;
    rarity?: string; corrupted?: boolean; identified?: boolean;
  };
}

export class Poe2TradeError extends Error {}

export class Poe2TradeClient {
  private search = new RatePolicy([{ max: 5, period: 10, penalty: 60 }, { max: 15, period: 60, penalty: 300 }]);
  private fetchPolicy = new RatePolicy([{ max: 12, period: 4, penalty: 10 }]);
  private data = new RatePolicy([{ max: 5, period: 10, penalty: 60 }]);
  private cache = new Map<string, { at: number; ttl: number; value: unknown }>();
  private queue: Promise<unknown> = Promise.resolve();

  /** Requests go one at a time, so concurrent tool calls share one budget. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async request<T>(policy: RatePolicy, method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
    return this.serial(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        await policy.acquire();
        const res = await fetch(url, {
          method,
          headers: { "User-Agent": USER_AGENT, "Content-Type": "application/json", Accept: "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        policy.update(res.headers);
        if (res.status === 429) {
          const retryAfter = Number(res.headers.get("retry-after") || "10");
          policy.block(retryAfter);
          if (attempt === 0 && retryAfter <= 30) continue;
          throw new Poe2TradeError(`Trade API rate limit hit; retry in ${retryAfter}s.`);
        }
        const text = await res.text();
        if (!res.ok) {
          let message = text.slice(0, 300);
          try { message = JSON.parse(text)?.error?.message ?? message; } catch { /* keep raw text */ }
          throw new Poe2TradeError(`Trade API ${res.status}: ${message}`);
        }
        return JSON.parse(text) as T;
      }
      throw new Poe2TradeError("Trade API request failed");
    });
  }

  private async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), ttl: ttlMs, value });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
    return value;
  }

  async leagues(): Promise<Array<{ id: string; text: string }>> {
    return this.cached("leagues", 60 * 60 * 1000, async () =>
      (await this.request<{ result: Array<{ id: string; text: string }> }>(this.data, "GET", `${BASE}/data/leagues`)).result);
  }

  async stats(): Promise<TradeStatEntry[]> {
    return this.cached("stats", 24 * 60 * 60 * 1000, async () => {
      const raw = await this.request<{ result: Array<{ id: string; entries: Array<{ id: string; text: string; type: string }> }> }>(
        this.data, "GET", `${BASE}/data/stats`);
      return raw.result.flatMap((g) => g.entries.map((e) => ({ ...e, group: g.id })));
    });
  }

  /** Options of a filter from /data/filters, e.g. ("type_filters", "category"). */
  async filterOptions(group: string, filter: string): Promise<TradeOption[]> {
    const all = await this.cached("filters", 24 * 60 * 60 * 1000, async () =>
      (await this.request<{ result: Array<{ id: string; filters: Array<{ id: string; option?: { options: TradeOption[] } }> }> }>(
        this.data, "GET", `${BASE}/data/filters`)).result);
    return all.find((g) => g.id === group)?.filters.find((f) => f.id === filter)?.option?.options ?? [];
  }

  /** The league to use when none is given: the current temporary league, else Standard. */
  async defaultLeague(): Promise<string> {
    if (process.env.POE2_LEAGUE) return process.env.POE2_LEAGUE;
    const leagues = await this.leagues();
    const temp = leagues.find((l) => !/standard|hardcore|\bhc\b|ssf|solo/i.test(l.id));
    return temp?.id ?? "Standard";
  }

  async searchItems(league: string, query: unknown): Promise<TradeSearchResult> {
    const key = `search:${league}:${JSON.stringify(query)}`;
    return this.cached(key, 60 * 1000, () =>
      this.request<TradeSearchResult>(this.search, "POST", `${BASE}/search/poe2/${encodeURIComponent(league)}`, query));
  }

  /** Listing details; the API serves at most 10 ids per request. */
  async fetchListings(ids: string[], queryId: string): Promise<TradeListing[]> {
    const out: TradeListing[] = [];
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      const res = await this.request<{ result: Array<TradeListing | null> }>(
        this.fetchPolicy, "GET", `${BASE}/fetch/${chunk.join(",")}?query=${encodeURIComponent(queryId)}&realm=poe2`);
      out.push(...res.result.filter((r): r is TradeListing => r !== null));
    }
    return out;
  }
}
