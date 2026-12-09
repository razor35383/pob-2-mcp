/**
 * PoE2 trade tools: leagues, stat lookup, search and price check against the
 * official trade2 API. Queries are built from plain arguments; stat filters
 * may be given by trade stat id or by their text ("maximum Life").
 */
import { Poe2TradeClient, TRADE_SITE, type TradeListing, type TradeStatEntry } from "../services/poe2TradeClient.js";
import { fmt, toExalted } from "./currencyHandlers.js";

type Text = { content: Array<{ type: "text"; text: string }> };
const text = (t: string): Text => ({ content: [{ type: "text", text: t }] });

let shared: Poe2TradeClient | null = null;
export const tradeClient = (): Poe2TradeClient => (shared ??= new Poe2TradeClient());

// ---------- stat lookup ----------

/** "+#% to Fire Resistance" and "+30% to fire resistance" both become "% to fire resistance". */
const normalizeStat = (s: string) =>
  s.toLowerCase().replace(/\[([^\]|]*)\|([^\]]*)\]/g, "$2").replace(/[[\]]/g, "")
    .replace(/[+-]?\d+(\.\d+)?/g, "#").replace(/[+#]/g, "").replace(/\s+/g, " ").trim();

const GROUP_ORDER = ["pseudo", "explicit", "implicit", "rune", "fractured", "desecrated", "enchant", "crafted", "skill", "sanctum"];

export function rankStats(all: TradeStatEntry[], query: string): TradeStatEntry[] {
  const q = normalizeStat(query);
  const words = q.split(" ").filter(Boolean);
  const scored: Array<{ e: TradeStatEntry; score: number }> = [];
  for (const e of all) {
    const t = normalizeStat(e.text);
    let score: number;
    if (t === q) score = 0;
    else if (t.includes(q)) score = 1;
    else if (words.every((w) => t.includes(w))) score = 2;
    else continue;
    const g = GROUP_ORDER.indexOf(e.group);
    scored.push({ e, score: score * 1000 + (g < 0 ? 99 : g) * 10 + Math.min(9, Math.floor(t.length / 20)) });
  }
  return scored.sort((a, b) => a.score - b.score).map((s) => s.e);
}

async function resolveStat(client: Poe2TradeClient, stat: { id?: string; text?: string }): Promise<TradeStatEntry> {
  const all = await client.stats();
  if (stat.id) {
    const found = all.find((e) => e.id === stat.id);
    if (!found) throw new Error(`Unknown trade stat id "${stat.id}". Use trade_find_stats to look it up.`);
    return found;
  }
  if (!stat.text) throw new Error("Each stat filter needs an id or a text");
  const best = rankStats(all, stat.text)[0];
  if (!best) throw new Error(`No trade stat matches "${stat.text}". Use trade_find_stats to look it up.`);
  return best;
}

// ---------- categories / options ----------

async function resolveOption(client: Poe2TradeClient, group: string, filter: string, value: string): Promise<string> {
  const options = await client.filterOptions(group, filter);
  const v = value.toLowerCase().trim();
  const hit = options.find((o) => o.id === value)
    ?? options.find((o) => o.text.toLowerCase() === v)
    ?? options.find((o) => o.text.toLowerCase().includes(v));
  if (!hit || hit.id === null) {
    const known = options.filter((o) => o.id).map((o) => `${o.id} (${o.text})`).slice(0, 60).join(", ");
    throw new Error(`Unknown ${filter} "${value}". Known: ${known}`);
  }
  return hit.id;
}

// ---------- query ----------

export interface TradeSearchArgs {
  league?: string;
  name?: string;
  base_type?: string;
  category?: string;
  rarity?: string;
  stats?: Array<{ id?: string; text?: string; min?: number; max?: number }>;
  min_price?: number;
  max_price?: number;
  currency?: string;
  min_ilvl?: number;
  status?: string;
  corrupted?: boolean;
  limit?: number;
}

async function buildQuery(client: Poe2TradeClient, args: TradeSearchArgs) {
  const usedStats: Array<{ entry: TradeStatEntry; min?: number; max?: number }> = [];
  for (const s of args.stats ?? []) usedStats.push({ entry: await resolveStat(client, s), min: s.min, max: s.max });

  const typeFilters: Record<string, unknown> = {};
  if (args.category) typeFilters.category = { option: await resolveOption(client, "type_filters", "category", args.category) };
  if (args.rarity) typeFilters.rarity = { option: await resolveOption(client, "type_filters", "rarity", args.rarity) };
  if (args.min_ilvl !== undefined) typeFilters.ilvl = { min: args.min_ilvl };

  const tradeFilters: Record<string, unknown> = {};
  if (args.min_price !== undefined || args.max_price !== undefined) {
    const option = args.currency ? await resolveOption(client, "trade_filters", "price", args.currency) : undefined;
    tradeFilters.price = { min: args.min_price, max: args.max_price, ...(option ? { option } : {}) };
  }

  const miscFilters: Record<string, unknown> = {};
  if (args.corrupted !== undefined) miscFilters.corrupted = { option: String(args.corrupted) };

  const filters: Record<string, unknown> = {};
  if (Object.keys(typeFilters).length) filters.type_filters = { filters: typeFilters };
  if (Object.keys(tradeFilters).length) filters.trade_filters = { filters: tradeFilters };
  if (Object.keys(miscFilters).length) filters.misc_filters = { filters: miscFilters };

  const query: Record<string, unknown> = {
    status: { option: args.status ?? "available" },
    stats: [{
      type: "and",
      filters: usedStats.map((s) => ({ id: s.entry.id, value: { min: s.min, max: s.max }, disabled: false })),
    }],
  };
  if (args.name) query.name = args.name;
  if (args.base_type) query.type = args.base_type;
  if (Object.keys(filters).length) query.filters = filters;

  return { body: { query, sort: { price: "asc" } }, usedStats };
}

// ---------- formatting ----------

const cleanMod = (m: unknown): string => {
  const s = typeof m === "string" ? m : (m as { description?: string })?.description ?? String(m);
  return s.replace(/\[([^\]|]*)\|([^\]]*)\]/g, "$2").replace(/\[([^\]]*)\]/g, "$1");
};

const MOD_LABELS: Record<string, string> = {
  enchantMods: "enchant", implicitMods: "implicit", runeMods: "rune", fracturedMods: "fractured",
  explicitMods: "", desecratedMods: "desecrated", craftedMods: "crafted",
};

function age(iso?: string): string {
  if (!iso) return "";
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 60) return `${mins}m ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

/** Exalted-orb value of one unit of each currency seen in these listings (from poe.ninja). */
type ExRates = Map<string, number>;

async function exaltedRates(league: string, listings: TradeListing[]): Promise<ExRates> {
  const rates: ExRates = new Map();
  for (const cur of new Set(listings.map((l) => l.listing.price?.currency).filter((c): c is string => !!c))) {
    const v = cur === "exalted" ? 1 : await toExalted(league, 1, cur);
    if (v !== undefined) rates.set(cur, v);
  }
  return rates;
}

const exValue = (l: TradeListing, rates: ExRates): number | undefined => {
  const p = l.listing.price;
  if (p?.amount === undefined || !p.currency) return undefined;
  const r = rates.get(p.currency);
  return r === undefined ? undefined : p.amount * r;
};

const priceOf = (l: TradeListing, rates?: ExRates) => {
  const p = l.listing.price;
  if (p?.amount === undefined) return "no price";
  const base = `${p.amount} ${p.currency}`;
  const ex = rates && p.currency !== "exalted" ? exValue(l, rates) : undefined;
  return ex === undefined ? base : `${base} (≈ ${fmt(ex)} ex)`;
};

function formatListing(l: TradeListing, i: number, rates: ExRates): string {
  const it = l.item;
  const title = [it.name, it.typeLine].filter(Boolean).join(" ");
  const flags = [it.rarity, it.ilvl ? `ilvl ${it.ilvl}` : "", it.corrupted ? "corrupted" : "", it.identified === false ? "unidentified" : ""]
    .filter(Boolean).join(", ");
  const lines = [`${i + 1}. **${priceOf(l, rates)}** — ${title} (${flags})`];
  for (const [field, label] of Object.entries(MOD_LABELS)) {
    const mods = it[field];
    if (!Array.isArray(mods)) continue;
    for (const m of mods) lines.push(`     ${label ? `[${label}] ` : ""}${cleanMod(m)}`);
  }
  lines.push(`     seller: ${l.listing.account?.name ?? "?"} · listed ${age(l.listing.indexed)}`);
  return lines.join("\n");
}

// ---------- tools ----------

export async function handleTradeLeagues(): Promise<Text> {
  const client = tradeClient();
  const leagues = await client.leagues();
  const def = await client.defaultLeague();
  return text(`=== PoE2 trade leagues ===\n\n${leagues.map((l) => `- ${l.id}${l.id === def ? "  ← default" : ""}`).join("\n")}`);
}

export async function handleTradeFindStats(args: { query: string; limit?: number }): Promise<Text> {
  if (!args?.query) throw new Error("query is required");
  const matches = rankStats(await tradeClient().stats(), args.query).slice(0, Math.min(args.limit ?? 15, 50));
  if (!matches.length) return text(`No trade stats match "${args.query}".`);
  return text(`=== Trade stats matching "${args.query}" ===\n\n` +
    matches.map((m) => `- ${m.id}  [${m.group}]  ${cleanMod(m.text)}`).join("\n") +
    "\n\nPseudo stats sum every source on the item (e.g. total resistance), so they are usually the right filter.");
}

export async function handleTradeSearch(args: TradeSearchArgs): Promise<Text> {
  const client = tradeClient();
  const league = args.league || (await client.defaultLeague());
  const { body, usedStats } = await buildQuery(client, args);
  const search = await client.searchItems(league, body);
  const limit = Math.max(1, Math.min(args.limit ?? 10, 20));
  const listings = search.result.length ? await client.fetchListings(search.result.slice(0, limit), search.id) : [];

  const header = [
    `=== PoE2 trade: ${league} ===`,
    `Matches: ${search.total}${search.total > search.result.length ? ` (first ${search.result.length} indexed)` : ""}, cheapest first`,
    `Open on site: ${TRADE_SITE}/${encodeURIComponent(league)}/${search.id}`,
  ];
  if (usedStats.length) {
    header.push("Stat filters used:");
    for (const s of usedStats) {
      const range = [s.min !== undefined ? `min ${s.min}` : "", s.max !== undefined ? `max ${s.max}` : ""].filter(Boolean).join(", ");
      header.push(`  - ${cleanMod(s.entry.text)} [${s.entry.id}]${range ? ` (${range})` : ""}`);
    }
  }
  if (!listings.length) return text(header.join("\n") + "\n\nNo listings found.");
  const rates = await exaltedRates(league, listings);
  return text(header.join("\n") + "\n\n" + listings.map((l, i) => formatListing(l, i, rates)).join("\n\n"));
}

export async function handleTradePriceCheck(args: { name?: string; base_type?: string; league?: string; rarity?: string; limit?: number }): Promise<Text> {
  if (!args?.name && !args?.base_type) throw new Error("Give an item name (uniques) or a base type");
  const client = tradeClient();
  const league = args.league || (await client.defaultLeague());
  const { body } = await buildQuery(client, { name: args.name, base_type: args.base_type, rarity: args.rarity ?? (args.name ? "unique" : undefined) });
  const search = await client.searchItems(league, body);
  const listings = search.result.length
    ? await client.fetchListings(search.result.slice(0, Math.max(1, Math.min(args.limit ?? 10, 20))), search.id)
    : [];
  const label = [args.name, args.base_type].filter(Boolean).join(" ");
  if (!listings.length) return text(`No listings for ${label} in ${league}.`);

  // Group by currency; listings already arrive cheapest first.
  const byCurrency = new Map<string, number[]>();
  for (const l of listings) {
    const p = l.listing.price;
    if (p?.amount === undefined || !p.currency) continue;
    byCurrency.set(p.currency, [...(byCurrency.get(p.currency) ?? []), p.amount]);
  }
  const summary = [...byCurrency.entries()].map(([cur, xs]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    return `${cur}: cheapest ${sorted[0]}, median ${sorted[Math.floor(sorted.length / 2)]} (${xs.length} listings)`;
  });
  // One number across currencies, using poe.ninja's exchange rates.
  const rates = await exaltedRates(league, listings);
  const inEx = listings.map((l) => exValue(l, rates)).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
  if (byCurrency.size > 1 && inEx.length) {
    summary.push(`all in exalted (poe.ninja rates): cheapest ${fmt(inEx[0])}, median ${fmt(inEx[Math.floor(inEx.length / 2)])} (${inEx.length} listings)`);
  }
  return text([
    `=== Price check: ${label} (${league}) ===`,
    `Matches: ${search.total} · ${TRADE_SITE}/${encodeURIComponent(league)}/${search.id}`,
    "",
    ...summary,
    "",
    "Cheapest listings:",
    ...listings.map((l, i) => `${i + 1}. ${priceOf(l, rates)} — ${[l.item.name, l.item.typeLine].filter(Boolean).join(" ")}${l.item.corrupted ? " (corrupted)" : ""} · ${age(l.listing.indexed)}`),
    "",
    "Prices are asking prices from the cheapest listings; the lowest ones are often stale or price-fixed.",
  ].join("\n"));
}
