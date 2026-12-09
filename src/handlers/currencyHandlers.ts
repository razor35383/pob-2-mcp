/**
 * PoE2 currency prices from poe.ninja (in-game Currency Exchange data).
 */
import { ninja, NINJA_CATEGORIES, type NinjaCategory, type NinjaPrice } from "../services/poeNinjaPoe2.js";

type Text = { content: Array<{ type: "text"; text: string }> };
const text = (t: string): Text => ({ content: [{ type: "text", text: t }] });

/** Readable number: more digits for small values, thousands separators for big ones. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "?";
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function resolveCategory(value?: string): NinjaCategory {
  if (!value) return "Currency";
  const v = value.toLowerCase().replace(/[\s_-]/g, "");
  const hit = NINJA_CATEGORIES.find((c) => c.toLowerCase() === v || c.toLowerCase().startsWith(v));
  if (!hit) throw new Error(`Unknown category "${value}". Known: ${NINJA_CATEGORIES.join(", ")}`);
  return hit;
}

async function referenceRates(league: string): Promise<{ exalted: number; chaos: number }> {
  const currency = await ninja().category(league, "Currency");
  const byId = (id: string) => currency.find((p) => p.id === id)?.divine ?? NaN;
  return { exalted: byId("exalted"), chaos: byId("chaos") };
}

function line(p: NinjaPrice, rates: { exalted: number; chaos: number }): string {
  const parts = [`${fmt(p.divine)} div`];
  if (Number.isFinite(rates.exalted)) parts.push(`${fmt(p.divine / rates.exalted)} ex`);
  if (Number.isFinite(rates.chaos)) parts.push(`${fmt(p.divine / rates.chaos)} chaos`);
  const extras = [
    p.change7d !== undefined ? `7d ${p.change7d > 0 ? "+" : ""}${fmt(p.change7d)}%` : "",
    p.volumeDivine !== undefined ? `volume ${fmt(p.volumeDivine)} div` : "",
  ].filter(Boolean).join(", ");
  return `- **${p.name}**: ${parts.join(" = ")}${extras ? `  (${extras})` : ""}`;
}

export async function handleCurrencyPrices(args: { query?: string; category?: string; league?: string; limit?: number }): Promise<Text> {
  const client = ninja();
  const league = args?.league || (await client.defaultLeague());
  const rates = await referenceRates(league);
  const limit = Math.max(1, Math.min(args?.limit ?? 25, 100));

  let list: NinjaPrice[];
  let title: string;
  if (args?.query) {
    const q = args.query.toLowerCase();
    const pool = args.category ? await client.category(league, resolveCategory(args.category)) : await client.all(league);
    list = pool.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase() === q);
    title = `matching "${args.query}"`;
  } else {
    const category = resolveCategory(args?.category);
    list = await client.category(league, category);
    title = category;
  }
  list = [...list].sort((a, b) => b.divine - a.divine).slice(0, limit);

  const header = [
    `=== PoE2 prices: ${title} (${league}, poe.ninja) ===`,
    `1 Divine Orb = ${fmt(1 / rates.exalted)} Exalted = ${fmt(1 / rates.chaos)} Chaos`,
    "",
  ];
  if (!list.length) return text(header.join("\n") + `Nothing found. Categories: ${NINJA_CATEGORIES.join(", ")}`);
  return text(header.join("\n") + list.map((p) => line(p, rates)).join("\n") +
    "\n\nSource: poe.ninja, built from the in-game Currency Exchange; values update every few minutes.");
}

export async function handleCurrencyConvert(args: { amount?: number; from: string; to?: string; league?: string }): Promise<Text> {
  if (!args?.from) throw new Error("from is required (e.g. 'divine')");
  const client = ninja();
  const league = args.league || (await client.defaultLeague());
  const amount = args.amount ?? 1;
  const from = await client.find(league, args.from);
  if (!from) throw new Error(`No poe.ninja price for "${args.from}" in ${league}`);
  const targets = args.to ? [args.to] : ["exalted", "divine", "chaos"];
  const lines: string[] = [];
  for (const t of targets) {
    const to = await client.find(league, t);
    if (!to) { lines.push(`- ${t}: no price on poe.ninja`); continue; }
    if (!args.to && to.id === from.id) continue;
    lines.push(`- ${fmt(amount)} ${from.name} = **${fmt((amount * from.divine) / to.divine)} ${to.name}**`);
  }
  return text([`=== Convert (${league}, poe.ninja) ===`, ...lines].join("\n"));
}

/**
 * Exalted-orb value of a trade price, for showing listings in one currency.
 * Returns undefined when poe.ninja has no rate for the currency.
 */
export async function toExalted(league: string, amount: number, currencyId: string): Promise<number | undefined> {
  try {
    const currency = await ninja().category(league, "Currency");
    const from = currency.find((p) => p.id === currencyId);
    const ex = currency.find((p) => p.id === "exalted");
    if (!from || !ex) return undefined;
    return (amount * from.divine) / ex.divine;
  } catch {
    return undefined;
  }
}
