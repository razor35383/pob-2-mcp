/**
 * Item Analysis and Upgrade Recommendations
 *
 * Analyzes equipped items and suggests upgrades based on build goals.
 * Works with both XML builds and Lua bridge for more accurate analysis.
 */

interface ItemSlotAnalysis {
  slot: string;
  currentItem: {
    name: string;
    baseName?: string;
    rarity?: string;
    itemLevel?: number;
  } | null;
  issues: string[];
  suggestions: string[];
  priority: 'high' | 'medium' | 'low';
}

interface ItemUpgradeRecommendation {
  summary: string;
  buildType: string;
  totalIssues: number;
  slotAnalysis: ItemSlotAnalysis[];
  generalSuggestions: string[];
}

export interface BuildStats {
  life?: number;
  energyShield?: number;
  evasion?: number;
  armour?: number;
  dps?: number;
  fireRes?: number;
  coldRes?: number;
  lightningRes?: number;
  chaosRes?: number;
  [key: string]: number | undefined;
}

/**
 * Is this PoB slot a real equippable gear slot (vs. UI sub-slots)?
 *
 * PoB's slot table mixes base slots with synthetic controls ("Weapon 1 Swap",
 * "Weapon 1Swap Abyssal Socket 5", jewel sockets reached via items). Hard-
 * coding a slot list drifted out of date the moment PoB added Ring 3/Grafts,
 * so consumers filter this predicate over the engine's OWN slot output
 * instead.
 */
export function isEquippableGearSlot(slot: string): boolean {
  return !/swap|abyssal|jewel|cluster/i.test(slot);
}

/**
 * Is this gear slot one the build can actually use?
 *
 * isEquippableGearSlot only drops synthetic sub-slots; PoB's ItemsTab
 * additionally HIDES real slots a build cannot use: Ring 3 (gated on the
 * AdditionalRingSlot mod flag), Graft 1/2 (only on the 3_27 tree) and the
 * inactive weapon-set variants. get_items carries that gate as `shown`
 * (Control:IsShown parity) — pass it via `shown` when available, and pass
 * `filled` when the slot currently holds an item.
 *
 * Rules, in order:
 * - Filled slots are always relevant: an item that exists is data, whatever
 *   the UI gate says (hiding it would silently drop equipped gear).
 * - Engine truth (shown) decides empties. Exception: base weapon slots with
 *   shown=false only mean the active item set uses the swap set
 *   (ItemsTab.lua L129-131); keeping them visible preserves the pre-existing
 *   analysis behavior instead of introducing new silent gaps.
 * - XML-only callers (raw build file, no engine; shown unknown) gate what is
 *   derivable from the file: Grafts require a 3_27 tree — mirroring
 *   ItemsTab.lua L148-150's treeVersion:find("3_27"); update alongside it if
 *   upstream bumps the gate. Ring 3's gate is a runtime mod flag invisible in
 *   raw XML, so an unknown empty Ring 3 stays hidden: a shopping list must
 *   never demand a "critical" purchase for a slot that is mostly not there.
 * Unrecognised names default to visible, so future PoB slots degrade to the
 * old behaviour rather than silently vanishing.
 */
export function isGearSlotVisible(
  slotName: string,
  opts: { shown?: boolean; treeVersion?: string; filled?: boolean } = {},
): boolean {
  if (opts.filled) return true;
  if (opts.shown !== undefined) {
    return opts.shown || /^weapon \d+$/i.test(slotName);
  }
  if (/graft/i.test(slotName)) return (opts.treeVersion ?? '').includes('3_27');
  if (/^ring 3$/i.test(slotName)) return false;
  // PoE2, XML-only: the number of charm slots comes from the belt, Arm/Leg are
  // optional league-mechanic limb slots, and the off-hand is legitimately empty
  // with a two-handed weapon, bow or crossbow. None of that is visible in the
  // raw file, so an empty one is not a gap worth flagging.
  if (/^(charm \d+|arm \d+|leg \d+|weapon 2)$/i.test(slotName)) return false;
  return true;
}

/**
 * Analyze build archetype from class and stats
 */
export function inferBuildArchetype(
  className?: string,
  ascendClassName?: string,
  stats?: BuildStats
): string {
  if (!className) return 'unknown';

  // Which pool the build leans on: ES-based when ES outweighs life,
  // hybrid when ES is at least half of life, otherwise life.
  const life = stats?.life || 0;
  const es = stats?.energyShield || 0;

  // Defense type
  const evasion = stats?.evasion || 0;
  const armour = stats?.armour || 0;
  let defenseType = '';
  if (evasion > armour * 1.5) defenseType = 'evasion';
  else if (armour > evasion * 1.5) defenseType = 'armour';
  else if (evasion > 1000 && armour > 1000) defenseType = 'hybrid';

  // PoE2: infer from the build's own numbers rather than a hard-coded
  // ascendancy table (the PoE1 one named classes PoE2 doesn't have).
  // Attacks report weapon accuracy; spells report a cast rate.
  const attack = (stats?.MainHandAccuracy || 0) > 0 || (stats?.FiringRate || 0) > 0;
  const spell = !attack && (stats?.CastSpeed || 0) > 0;
  const damage = attack ? '-attack' : spell ? '-spell' : '';

  const pool = es > life ? 'es' : es >= life * 0.5 && es > 0 ? 'hybrid-life-es' : 'life';
  return `${pool}${defenseType ? `-${defenseType}` : ''}${damage}`;
}

/**
 * Analyze a single item slot
 */
function analyzeItemSlot(
  slot: string,
  item: { name: string; baseName?: string; rarity?: string } | null,
  buildArchetype: string,
  stats: BuildStats
): ItemSlotAnalysis {
  const analysis: ItemSlotAnalysis = {
    slot,
    currentItem: item,
    issues: [],
    suggestions: [],
    priority: 'low',
  };

  if (!item || !item.name) {
    analysis.issues.push('Slot is empty');
    analysis.priority = 'high';
    analysis.suggestions.push(`Equip a ${slot.toLowerCase()} to gain defensive stats and offensive bonuses`);
    return analysis;
  }

  const itemName = item.name.toLowerCase();
  const rarity = item.rarity?.toLowerCase() || '';

  // Weapon slots
  if (slot.includes('Weapon')) {
    if (buildArchetype.includes('spell')) {
      analysis.suggestions.push('Look for +levels to spell skills and spell damage on a wand, staff or focus');
    }
    if (buildArchetype.includes('attack') && (itemName.includes('white') || rarity === 'normal')) {
      analysis.issues.push('Using a normal/white weapon significantly reduces damage');
      analysis.priority = 'high';
      analysis.suggestions.push('Upgrade to a rare weapon with high physical DPS or elemental damage');
    }
  }

  // PoE2 note: no absolute life/ES targets here — PoE1's numbers don't carry
  // over, and the build's own pool is reported once in the general section.
  const pool = buildArchetype.startsWith('es') ? 'energy shield' : 'life';

  // Body Armour
  if (slot === 'Body Armour') {
    analysis.suggestions.push(`Body armour is the biggest single source of ${pool} and base defences`);
    if (rarity === 'unique') {
      analysis.suggestions.push('Ensure unique body armour synergizes with your build');
    }
  }

  // Boots
  if (slot === 'Boots') {
    analysis.suggestions.push('Ensure boots have movement speed (up to 35% on rares)');
    analysis.suggestions.push(`Look for boots with ${pool} and relevant resistances`);
  }

  // Helmet
  if (slot === 'Helmet') {
    analysis.suggestions.push(`Look for a helmet with ${pool} and resistances`);
  }

  // Rings and Amulet
  if (slot.includes('Ring') || slot === 'Amulet') {
    const lowRes = (stats.fireRes || 0) < 75 || (stats.coldRes || 0) < 75 || (stats.lightningRes || 0) < 75;

    if (lowRes) {
      analysis.issues.push('Resistances may not be capped');
      analysis.priority = 'medium';
      analysis.suggestions.push('Ensure jewelry provides resistances to cap at 75%');
    }

  }

  // Belt
  if (slot === 'Belt') {
    analysis.suggestions.push(`Look for a belt with ${pool} and resistances; the belt base decides how many charm slots you get`);
  }

  // Gloves
  if (slot === 'Gloves') {
    if (buildArchetype.includes('attack')) {
      analysis.suggestions.push('Ensure gloves have attack speed, accuracy or added damage');
    }
  }

  // Set priority based on issues
  if (analysis.issues.length > 0 && analysis.priority === 'low') {
    analysis.priority = 'medium';
  }

  return analysis;
}

/**
 * Check resistance caps
 */
function checkResistances(stats: BuildStats): {
  capped: boolean;
  missing: string[];
  recommendations: string[];
} {
  const result = {
    capped: true,
    missing: [] as string[],
    recommendations: [] as string[],
  };

  const fireRes = stats.fireRes || 0;
  const coldRes = stats.coldRes || 0;
  const lightningRes = stats.lightningRes || 0;
  const chaosRes = stats.chaosRes || 0;

  if (fireRes < 75) {
    result.capped = false;
    result.missing.push(`Fire Resistance: ${fireRes}% (need ${75 - fireRes}% more)`);
  }
  if (coldRes < 75) {
    result.capped = false;
    result.missing.push(`Cold Resistance: ${coldRes}% (need ${75 - coldRes}% more)`);
  }
  if (lightningRes < 75) {
    result.capped = false;
    result.missing.push(`Lightning Resistance: ${lightningRes}% (need ${75 - lightningRes}% more)`);
  }

  if (!result.capped) {
    result.recommendations.push('Priority: Cap elemental resistances at 75% for all content');
    result.recommendations.push('Get resistances from gear affixes, runes/soul cores in sockets, or resistance passives');
  }

  if (chaosRes < 0) {
    result.recommendations.push(`Chaos Resistance is ${chaosRes}% - chaos hits and poison will hurt; aim for positive chaos res`);
  }

  return result;
}

/**
 * Analyze all equipped items and provide recommendations
 */
export function analyzeEquippedItems(
  items: Array<{ slot: string; name?: string; baseName?: string; rarity?: string; shown?: boolean }>,
  className?: string,
  ascendClassName?: string,
  stats?: BuildStats
): ItemUpgradeRecommendation {
  const buildArchetype = inferBuildArchetype(className, ascendClassName, stats);
  const buildStats = stats || {};

  const slotAnalysis: ItemSlotAnalysis[] = [];

  // Analyze the slots the engine actually reports (filtered to real gear
  // slots), NOT a hard-coded list: the old 15-name table missed Ring 3 and
  // Grafts on current PoB and produced phantom 'Slot is empty' spam for
  // builds whose slot layout differs from 3.27-era. Slots PoB itself hides
  // for this build (shown=false) are not applicable, not empty.
  const seenSlots = new Set<string>();
  for (const item of items) {
    if (!item.slot || !isEquippableGearSlot(item.slot) || seenSlots.has(item.slot)) continue;
    const name = item.name?.trim();
    const filled = Boolean(name || item.baseName?.trim());
    if (!isGearSlotVisible(item.slot, { shown: item.shown, filled })) continue;
    seenSlots.add(item.slot);
  }

  // Analyze each slot
  for (const expectedSlot of seenSlots) {
    const item = items.find((i) => i.slot === expectedSlot);
    const itemData = item
      ? { name: item.name || '', baseName: item.baseName, rarity: item.rarity }
      : null;

    const analysis = analyzeItemSlot(expectedSlot, itemData, buildArchetype, buildStats);
    slotAnalysis.push(analysis);
  }

  // General suggestions
  const generalSuggestions: string[] = [];

  // Resistance check
  const resCheck = checkResistances(buildStats);
  if (!resCheck.capped) {
    generalSuggestions.push('⚠️ Elemental resistances are not capped!');
    generalSuggestions.push(...resCheck.missing);
    generalSuggestions.push(...resCheck.recommendations);
  }

  // Report the pool as-is; PoE1's "aim for 5000 life" targets don't apply.
  const life = buildStats.life || 0;
  const es = buildStats.energyShield || 0;
  if (life || es) {
    generalSuggestions.push(`Pool: ${Math.round(life)} life, ${Math.round(es)} energy shield`);
  }
  if (resCheck.capped && (buildStats.chaosRes || 0) < 0) {
    generalSuggestions.push(...resCheck.recommendations);
  }

  const totalIssues = slotAnalysis.reduce((sum, s) => sum + s.issues.length, 0);

  return {
    summary: `Found ${totalIssues} issue${totalIssues !== 1 ? 's' : ''} across ${slotAnalysis.length} equipment slots`,
    buildType: buildArchetype,
    totalIssues,
    slotAnalysis,
    generalSuggestions,
  };
}

/**
 * Format item analysis for display
 */
export function formatItemAnalysis(analysis: ItemUpgradeRecommendation): string {
  let output = '=== Item Upgrade Analysis ===\n\n';

  output += `Build Type: ${analysis.buildType}\n`;
  output += `${analysis.summary}\n\n`;

  // General suggestions first
  if (analysis.generalSuggestions.length > 0) {
    output += '=== General Recommendations ===\n';
    for (const suggestion of analysis.generalSuggestions) {
      output += `${suggestion}\n`;
    }
    output += '\n';
  }

  // High priority issues
  const highPriority = analysis.slotAnalysis.filter((s) => s.priority === 'high');
  if (highPriority.length > 0) {
    output += '=== High Priority Upgrades ===\n';
    for (const slot of highPriority) {
      output += `\n**${slot.slot}**\n`;
      if (slot.currentItem?.name) {
        output += `  Current: ${slot.currentItem.name}\n`;
      } else {
        output += `  Current: (empty)\n`;
      }
      for (const issue of slot.issues) {
        output += `  ⚠️ ${issue}\n`;
      }
      for (const suggestion of slot.suggestions) {
        output += `  → ${suggestion}\n`;
      }
    }
    output += '\n';
  }

  // Medium priority
  const mediumPriority = analysis.slotAnalysis.filter((s) => s.priority === 'medium');
  if (mediumPriority.length > 0) {
    output += '=== Medium Priority Upgrades ===\n';
    for (const slot of mediumPriority) {
      output += `\n**${slot.slot}**\n`;
      if (slot.currentItem?.name) {
        output += `  Current: ${slot.currentItem.name}\n`;
      }
      for (const issue of slot.issues) {
        output += `  ⚠️ ${issue}\n`;
      }
      for (const suggestion of slot.suggestions) {
        output += `  → ${suggestion}\n`;
      }
    }
    output += '\n';
  }

  // Low priority suggestions (collapsed)
  const lowPriority = analysis.slotAnalysis.filter(
    (s) => s.priority === 'low' && s.suggestions.length > 0
  );
  if (lowPriority.length > 0) {
    output += '=== Optional Optimizations ===\n';
    for (const slot of lowPriority) {
      if (slot.suggestions.length > 0) {
        output += `${slot.slot}: ${slot.suggestions.join('; ')}\n`;
      }
    }
  }

  return output;
}
