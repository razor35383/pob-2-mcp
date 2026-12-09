/**
 * poe.ninja economy data for Path of Exile 2.
 *
 * poe.ninja aggregates the in-game Currency Exchange, which is where nearly all
 * PoE2 currency changes hands (the trade site's bulk exchange is almost empty).
 * Every value is quoted in Divine Orbs (`primaryValue`).
 */
import { getJson } from "../utils/httpJson.js";

const BASE = "https://poe.ninja/poe2/api";
const USER_AGENT = process.env.POE_TRADE_USER_AGENT || "pob-2-mcp/0.1 (MCP server for Path of Building PoE2)";
const TTL_MS = 15 * 60 * 1000;

/** Exchange categories poe.ninja publishes for PoE2. */
export const NINJA_CATEGORIES = [
  "Currency", "Fragments", "Runes", "SoulCores", "Essences", "Idols", "UncutGems",
  "LineageSupportGems", "Expedition", "Ritual", "Delirium", "Breach", "Abyss",
] as const;
export type NinjaCategory = (typeof NINJA_CATEGORIES)[number];

export interface NinjaPrice {
  id: string;
  name: string;
  category: NinjaCategory;
  /** Value of one unit in Divine Orbs. */
  divine: number;
  /** Traded volume over the period, in Divine Orbs. */
  volumeDivine?: number;
  /** Percent change over the last 7 days. */
  change7d?: number;
}

interface Overview {
  core?: { items?: Array<{ id: string; name: string }>; primary?: string; secondary?: string; rates?: Record<string, number> };
  lines?: Array<{ id: string; primaryValue?: number; volumePrimaryValue?: number; sparkline?: { totalChange?: number } }>;
  items?: Array<{ id: string; name: string }>;
}

interface IndexState { economyLeagues?: Array<{ name: string; displayName?: string }> }

export class PoeNinjaPoe2 {
  private cache = new Map<string, { at: number; value: unknown }>();

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  async leagues(): Promise<string[]> {
    const idx = await this.cached("index", () => getJson<IndexState>(`${BASE}/data/index-state`, USER_AGENT));
    return (idx.economyLeagues ?? []).map((l) => l.name);
  }

  /** The current challenge league poe.ninja indexes, else Standard. */
  async defaultLeague(): Promise<string> {
    if (process.env.POE2_LEAGUE) return process.env.POE2_LEAGUE;
    const leagues = await this.leagues();
    return leagues.find((l) => !/standard|hardcore|\bhc\b|ssf/i.test(l)) ?? "Standard";
  }

  async category(league: string, category: NinjaCategory): Promise<NinjaPrice[]> {
    return this.cached(`${league}:${category}`, async () => {
      const url = `${BASE}/economy/exchange/current/overview?league=${encodeURIComponent(league)}&type=${category}`;
      const data = await getJson<Overview>(url, USER_AGENT);
      const names = new Map((data.items ?? []).map((i) => [i.id, i.name]));
      for (const i of data.core?.items ?? []) names.set(i.id, i.name);
      const prices: NinjaPrice[] = (data.lines ?? [])
        .filter((l) => typeof l.primaryValue === "number" && l.primaryValue > 0)
        .map((l) => ({
          id: l.id,
          name: names.get(l.id) ?? l.id,
          category,
          divine: l.primaryValue as number,
          volumeDivine: l.volumePrimaryValue,
          change7d: l.sparkline?.totalChange,
        }));
      // The reference currency itself has no line of its own.
      if (category === "Currency" && data.core?.primary && !prices.some((p) => p.id === data.core!.primary)) {
        prices.push({ id: data.core.primary, name: names.get(data.core.primary) ?? data.core.primary, category, divine: 1 });
      }
      return prices;
    });
  }

  /** Every category, fetched one at a time to stay gentle on poe.ninja. */
  async all(league: string): Promise<NinjaPrice[]> {
    const out: NinjaPrice[] = [];
    for (const c of NINJA_CATEGORIES) {
      try {
        out.push(...(await this.category(league, c)));
      } catch {
        // A missing category should not hide the rest.
      }
    }
    return out;
  }

  /** Find one entry by id or name (exact, then partial), searching Currency first. */
  async find(league: string, query: string): Promise<NinjaPrice | undefined> {
    const q = query.toLowerCase().trim();
    const currency = await this.category(league, "Currency");
    const pick = (list: NinjaPrice[]) =>
      list.find((p) => p.id.toLowerCase() === q || p.name.toLowerCase() === q)
      ?? list.find((p) => p.name.toLowerCase().includes(q));
    return pick(currency) ?? pick(await this.all(league));
  }
}

let shared: PoeNinjaPoe2 | null = null;
export const ninja = (): PoeNinjaPoe2 => (shared ??= new PoeNinjaPoe2());
