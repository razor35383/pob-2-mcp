import type { BuildService } from "../services/buildService.js";
import type { PoBGem, PoBSkill } from "../types.js";
import type { PoBLuaApiClient } from "../pobLuaBridge.js";
import { wrapHandler } from "../utils/errorHandling.js";
import { activeSkillSet, asArray } from "../utils/xmlCollections.js";

interface SkillGemHandlerContext {
  buildService: BuildService;
  pobDirectory?: string;
  getLuaClient?: () => PoBLuaApiClient | null;
  ensureLuaClient?: () => Promise<void>;
}

/** PoE2 uncut skill gems top out at level 20 (21 with a corruption). */
const MAX_SKILL_GEM_LEVEL = 20;
const MAX_QUALITY = 20;

const isSupport = (gem: PoBGem) => /SupportGem/i.test(gem.gemId ?? "") || /^Support/i.test(gem.skillId ?? "");
const isEnabled = (flag?: string) => flag !== "false";
const gemName = (gem: PoBGem) => gem.nameSpec || gem.name || gem.skillId || "Unknown gem";

function describeGroup(skill: PoBSkill, index: number, isMain: boolean): string[] {
  const gems = asArray(skill.Gem);
  const actives = gems.filter((g) => !isSupport(g));
  const supports = gems.filter(isSupport);
  const lines: string[] = [];
  const title = skill.label?.trim() || actives.map(gemName).join(" + ") || "(no active skill)";

  lines.push(`[${index}] ${title}${isMain ? "  ← main skill" : ""}${isEnabled(skill.enabled) ? "" : "  (group disabled)"}`);

  const notes: string[] = [];
  for (const gem of actives) {
    const level = parseInt(gem.level ?? "0", 10) || 0;
    const quality = parseInt(gem.quality ?? "0", 10) || 0;
    lines.push(`    Skill: ${gemName(gem)} — level ${level}, quality ${quality}%${isEnabled(gem.enabled) ? "" : " (disabled)"}`);
    if (!isEnabled(gem.enabled)) continue;
    if (level > 0 && level < MAX_SKILL_GEM_LEVEL) notes.push(`${gemName(gem)} is level ${level}: a higher uncut gem adds damage/effect`);
    if (quality < MAX_QUALITY) notes.push(`${gemName(gem)} has ${quality}% quality (max ${MAX_QUALITY}%)`);
  }

  if (supports.length === 0) {
    lines.push("    Supports: none");
    if (actives.length > 0) notes.push("No support gems in this group");
  } else {
    lines.push(`    Supports (${supports.length}): ${supports.map((g) => gemName(g) + (isEnabled(g.enabled) ? "" : " (disabled)")).join(", ")}`);
    const disabled = supports.filter((g) => !isEnabled(g.enabled));
    if (disabled.length > 0) notes.push(`Disabled supports: ${disabled.map(gemName).join(", ")}`);
  }

  for (const note of notes) lines.push(`    • ${note}`);
  return lines;
}

/**
 * analyze_skill_links: lists the build's skill groups straight from the file.
 *
 * PoE2 rewrite: the PoE1 version rated supports against a hard-coded PoE1 gem
 * database and archetype table and flagged support level/quality, none of
 * which applies to PoE2 (supports have no level or quality). This reports
 * what the build actually contains and only flags what the data shows.
 */
export async function handleAnalyzeSkillLinks(
  context: SkillGemHandlerContext,
  args?: { build_name?: string; skill_index?: number }
) {
  return wrapHandler('analyze skill links', async () => {
    if (!args?.build_name) {
      throw new Error("build_name is required");
    }

    const build = await context.buildService.readBuild(args.build_name);
    const groups = asArray(activeSkillSet(build)?.Skill);
    if (groups.length === 0) {
      return { content: [{ type: "text" as const, text: "This build has no skill groups." }] };
    }

    // mainSocketGroup is 1-based in PoB.
    const mainIndex = (parseInt(build.Build?.mainSocketGroup ?? "1", 10) || 1) - 1;

    let selected = groups.map((g, i) => [g, i] as const);
    if (args.skill_index !== undefined) {
      const group = groups[args.skill_index];
      if (!group) throw new Error(`skill_index ${args.skill_index} is out of range (0-${groups.length - 1})`);
      selected = [[group, args.skill_index]];
    }

    const lines = [`=== Skill Groups (${groups.length}) ===`, ""];
    for (const [group, index] of selected) {
      lines.push(...describeGroup(group, index, index === mainIndex), "");
    }

    const totalSupports = groups.reduce((n, g) => n + asArray(g.Gem).filter(isSupport).length, 0);
    lines.push(`Total support gems in use: ${totalSupports}`);

    return { content: [{ type: "text" as const, text: lines.join("\n") }] };
  });
}
