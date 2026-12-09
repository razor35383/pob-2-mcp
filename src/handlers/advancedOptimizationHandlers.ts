import { toFiniteNumber, type PoBLuaApiClient } from "../pobLuaBridge.js";
import { noteIgnoredError } from '../utils/errorHandling.js';
import type { BuildService } from "../services/buildService.js";
import { activeItemSlotsOf, itemTextMapOf } from "../utils/pobXml.js";
import {
  analyzeEquippedItems,
  formatItemAnalysis,
  inferBuildArchetype,
  type BuildStats,
} from "../itemAnalyzer.js";
import { resolveBuildFile } from "../utils/pathSanitizer.js";
import { loadBuildIfDifferent, readNamedBuild } from "../utils/namedBuild.js";
import { activeSkillSet, asArray } from "../utils/xmlCollections.js";

interface AdvancedOptimizationContext {
  buildService: BuildService;
  pobDirectory: string;
  getLuaClient: () => PoBLuaApiClient | null;
  ensureLuaClient: () => Promise<void>;
}

/**
 * Analyze equipped items and suggest upgrades
 */
export async function handleAnalyzeItems(
  context: AdvancedOptimizationContext,
  buildName?: string
) {
  try {
    let items: Array<{ slot: string; name?: string; baseName?: string; rarity?: string }> = [];
    let className: string | undefined;
    let ascendClassName: string | undefined;
    let stats: BuildStats | undefined;

    // Try to use Lua client for accurate data if available
    try {
      await context.ensureLuaClient();
    } catch (e) { noteIgnoredError("Lua unavailable — fall back to XML below", e); }
    const luaClient = context.getLuaClient();

    if (luaClient) {
      // Load build into Lua only if a different build (or no build) is currently loaded.
      // Preserves any select_spec / select_item_set changes made in the current session.
      if (buildName) {
        await loadBuildIfDifferent(luaClient, buildName, context.pobDirectory);
      }

      try {
        const luaItems = await luaClient.getItems();
        items = luaItems.map((item) => ({
          slot: item.slot,
          name: item.name,
          baseName: item.baseName,
          rarity: item.rarity,
          shown: item.shown,
        }));

        // Get stats from Lua
        const luaStats = await luaClient.getStats();
        stats = {
          life: toFiniteNumber(luaStats.Life),
          energyShield: toFiniteNumber(luaStats.EnergyShield),
          evasion: toFiniteNumber(luaStats.Evasion),
          armour: toFiniteNumber(luaStats.Armour),
          dps: toFiniteNumber(luaStats.TotalDPS),
          fireRes: toFiniteNumber(luaStats['FireResist']),
          coldRes: toFiniteNumber(luaStats['ColdResist']),
          lightningRes: toFiniteNumber(luaStats['LightningResist']),
          chaosRes: toFiniteNumber(luaStats['ChaosResist']),
        };

        // Class names come from the engine itself: PoE2's classes and ids
        // differ from PoE1's, so no hard-coded id table.
        stats.MainHandAccuracy = toFiniteNumber(luaStats.MainHandAccuracy);
        stats.CastSpeed = toFiniteNumber(luaStats.CastSpeed);
        try {
          const info = await luaClient.getBuildInfo();
          className = info.className || undefined;
          ascendClassName = info.ascendClassName || undefined;
        } catch (e) { noteIgnoredError("Class info unavailable — analyze items without it", e); }
      } catch (error) {
        if (!buildName) {
          throw new Error(
            'No build loaded in Lua client and no build_name provided. Load a build first or provide build_name.'
          );
        }
        // Fall through to XML parsing below
      }
    }

    // Fall back to XML if no Lua data
    if (items.length === 0 && buildName) {
      const build = await context.buildService.readBuild(buildName);

      className = className || build.Build?.className;
      ascendClassName = build.Build?.ascendClassName;

      // Extract items from XML — via the shared active-set normalisation:
      // ItemSet is an array whenever a build has >1 gear set, which the
      // previous single-object read silently mishandled.
      const xmlSlots = activeItemSlotsOf(build);
      if (xmlSlots.length > 0) {
        // Slot elements carry no item text - the bodies live in Items/Item,
        // joined by itemId (same lookup ShoppingListService uses). No engine
        // here, so hidden-empty gating relies on treeVersion alone; an empty
        // Graft/Ring 3 that the engine WOULD hide is simply not flagged in
        // this fallback path (better silence than false demands).
        const itemTexts = itemTextMapOf(build);
        items = xmlSlots.map((slot) => {
          const filled = Boolean(slot.itemId && slot.itemId !== '0');
          const itemText = filled ? itemTexts.get(String(slot.itemId)) ?? '' : '';
          const lines = itemText.split('\n');
          const rarity = lines.find((l) => /^Rarity:/.test(l.trim()))?.split(':').slice(1).join(':').trim();
          const name = lines.find((l) => l.trim() !== '' && !/^(Item Class|Rarity):/.test(l.trim()))?.trim() ?? '';

          return {
            slot: slot.name || 'Unknown',
            name,
            rarity,
          };
        });
      }

      // Extract stats from XML
      if (!stats && build.Build?.PlayerStat) {
        const statsArray = Array.isArray(build.Build.PlayerStat)
          ? build.Build.PlayerStat
          : [build.Build.PlayerStat];

        const raw: BuildStats = {};
        for (const stat of statsArray) {
          const key = stat.stat.replace(/\s+/g, '');
          raw[key] = parseFloat(stat.value) || 0;
        }
        // The analyzer reads camelCase fields; PoB writes its own stat names.
        stats = {
          ...raw,
          life: raw.Life,
          energyShield: raw.EnergyShield,
          evasion: raw.Evasion,
          armour: raw.Armour,
          dps: raw.CombinedDPS ?? raw.TotalDPS,
          fireRes: raw.FireResist,
          coldRes: raw.ColdResist,
          lightningRes: raw.LightningResist,
          chaosRes: raw.ChaosResist,
        };
      }
    }

    // Analyze items
    const analysis = analyzeEquippedItems(items, className, ascendClassName, stats);
    const formatted = formatItemAnalysis(analysis);

    return {
      content: [
        {
          type: "text" as const,
          text: formatted,
        },
      ],
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to analyze items: ${errorMsg}`);
  }
}
