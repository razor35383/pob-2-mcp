import type { PoBBuild, BuildValidation, ValidationIssue, FlaskAnalysis } from "../types.js";

/**
 * Stats view consumed by the validators: Lua bridge's flat stat object
 * (values may arrive as numbers or numeric strings) or the Map extracted
 * from XML `<PlayerStat>` entries. `statValue`/`getResist` are the only
 * accessors and they normalise the numeric-string case.
 */
type ValidationStats = Record<string, unknown> | Map<string, number>;

/** Numeric value of a stat, or null when absent or non-numeric. */
function statValue(stats: ValidationStats, key: string): number | null {
  const raw = stats instanceof Map ? stats.get(key) : (stats as Record<string, unknown>)[key];
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export class ValidationService {
  /**
   * Validate a complete build and return all issues found
   *
   * @param build - Build data from XML
   * @param flaskAnalysis - Flask analysis (optional)
   * @param luaStats - Stats from Lua bridge (optional, more accurate)
   */
  validateBuild(
    build: PoBBuild,
    flaskAnalysis: FlaskAnalysis | null = null,
    luaStats?: ValidationStats
  ): BuildValidation {
    const criticalIssues: ValidationIssue[] = [];
    const warnings: ValidationIssue[] = [];
    const recommendations: ValidationIssue[] = [];

    // Prefer Lua stats, fall back to XML stats
    const stats = luaStats || this.extractStats(build);

    // Run validation rules
    // PoE2: only checks the build's own numbers can prove. The PoE1 rules
    // (level-based life targets, flask-suffix immunities, suppression/Grace
    // defensive layers, PoE1 support-gem damage scaling) were removed.
    this.validateResistances(stats, criticalIssues, warnings);
    this.validateSpirit(stats, criticalIssues);
    this.validateMana(stats, criticalIssues, warnings, recommendations);
    this.validateAccuracy(stats, criticalIssues, warnings);

    // Calculate overall score
    const overallScore = this.calculateScore(criticalIssues, warnings, recommendations);
    const isValid = criticalIssues.length === 0;

    // Generate summary
    const summary = this.generateSummary(overallScore);

    return {
      isValid,
      overallScore,
      criticalIssues,
      warnings,
      recommendations,
      summary,
    };
  }

  private extractStats(build: PoBBuild): Map<string, number> {
    const stats = new Map<string, number>();

    if (!build.Build?.PlayerStat) {
      return stats;
    }

    const statArray = Array.isArray(build.Build.PlayerStat)
      ? build.Build.PlayerStat
      : [build.Build.PlayerStat];

    for (const stat of statArray) {
      const value = parseFloat(stat.value);
      if (!isNaN(value)) {
        stats.set(stat.stat, value);
      }
    }

    return stats;
  }

  private validateResistances(
    stats: ValidationStats,
    criticalIssues: ValidationIssue[],
    warnings: ValidationIssue[]
  ): void {
    // Get resist value (works with both Lua stats object and Map from XML).
    // Returns null when the stat is absent so callers can skip checks rather
    // than treating a missing stat as 0% (which would be a false positive).
    const getResist = (key: string): number | null => statValue(stats, key);

    const resistCap = 75;
    const resistances = [
      { key: 'FireResist', name: 'Fire' },
      { key: 'ColdResist', name: 'Cold' },
      { key: 'LightningResist', name: 'Lightning' },
      { key: 'ChaosResist', name: 'Chaos' },
    ];

    for (const { key, name } of resistances) {
      const value = getResist(key);
      if (value == null) continue; // stat unavailable — skip rather than false-positive

      if (key !== 'ChaosResist' && value < resistCap) {
        criticalIssues.push(this.createResistIssue(name, value, resistCap));
      } else if (key === 'ChaosResist') {
        if (value < -30) {
          criticalIssues.push(this.createChaosResistWarning(value, 'critical'));
        } else if (value < 0) {
          warnings.push(this.createChaosResistWarning(value, 'warning'));
        }
      }
    }
  }

  private createResistIssue(name: string, current: number, cap: number): ValidationIssue {
    return {
      severity: 'critical',
      category: 'resistances',
      title: `${name} Resistance Too Low`,
      description: `${name} resistance is ${current}%. You need ${cap}% for endgame content.`,
      currentValue: current,
      recommendedValue: cap,
      suggestions: [
        `Find +${cap - current}% ${name} Resistance: a resistance suffix on gear, or a resistance rune/soul core in a socket`,
        `Allocate resistance nodes on the passive tree`,
        `Upgrade jewelry pieces - rings and amulets can have high resistance rolls`,
      ],
      location: 'Gear',
    };
  }

  private createChaosResistWarning(value: number, severity: 'critical' | 'warning'): ValidationIssue {
    const isCritical = severity === 'critical';
    return {
      severity,
      category: 'resistances',
      title: isCritical ? 'Chaos Resistance Critically Low' : 'Negative Chaos Resistance',
      description: isCritical
        ? `Chaos resistance is ${value}%. This is dangerously low — chaos damage bypasses energy shield and will kill you quickly in endgame content.`
        : `Chaos resistance is ${value}%. Negative chaos resist makes you take more chaos damage.`,
      currentValue: value,
      recommendedValue: isCritical ? 20 : 0,
      suggestions: [
        `Look for chaos resistance suffixes on gear (rings, amulet, belt)`,
        `Consider taking chaos resistance notables on the tree`,
        ...(isCritical ? [`Prioritize this — at ${value}% you take ${Math.round((1 + Math.abs(value) / 100) * 100)}% of chaos damage`] : []),
      ],
      location: 'Gear',
    };
  }

  /** PoE2 persistent skills reserve Spirit; reserving more than you have disables them. */
  private validateSpirit(
    stats: ValidationStats,
    criticalIssues: ValidationIssue[]
  ): void {
    const spirit = statValue(stats, 'Spirit');
    const unreserved = statValue(stats, 'SpiritUnreserved');
    if (spirit == null || unreserved == null || unreserved >= 0) return;

    criticalIssues.push({
      severity: 'critical',
      category: 'spirit',
      title: 'Spirit Over-Reserved',
      description: `Persistent skills reserve ${(spirit - unreserved).toFixed(0)} Spirit but you only have ${spirit.toFixed(0)} (${unreserved.toFixed(0)} unreserved). Not all of them can be active at once, so the build's numbers assume buffs you can't run.`,
      currentValue: unreserved,
      recommendedValue: 0,
      suggestions: [
        'Disable or remove a persistent buff/minion skill',
        'Get more Spirit: Spirit on a sceptre, body armour or amulet, or Spirit passives',
        'Use supports that lower reservation',
      ],
      location: 'Skills & Gear',
    });
  }

  private validateMana(
    stats: ValidationStats,
    criticalIssues: ValidationIssue[],
    warnings: ValidationIssue[],
    recommendations: ValidationIssue[]
  ): void {
    // Get mana stats (works with both Lua stats object and Map from XML)
    const getMana = (key: string): number => statValue(stats, key) ?? 0;

    const mana = getMana('Mana');
    const manaUnreserved = getMana('ManaUnreserved');
    const manaRegen = getMana('ManaRegen');

    // Skip if no mana data available
    if (mana === 0 && manaUnreserved === 0) {
      return;
    }

    // Check unreserved mana
    if (manaUnreserved < 50) {
      criticalIssues.push({
        severity: 'critical',
        category: 'mana',
        title: 'Insufficient Unreserved Mana',
        description: `Only ${manaUnreserved.toFixed(0)} unreserved mana. You need at least 50 to cast most skills.`,
        currentValue: manaUnreserved,
        recommendedValue: 100,
        suggestions: [
          'Reduce mana reservation',
          'Add maximum mana to gear or the tree',
          'Lower skill costs with cost-reducing supports',
        ],
        location: 'Gear & Skills',
      });
    } else if (manaUnreserved < 100) {
      warnings.push({
        severity: 'warning',
        category: 'mana',
        title: 'Low Unreserved Mana',
        description: `${manaUnreserved.toFixed(0)} unreserved mana is low. You may struggle with mana-intensive skills.`,
        currentValue: manaUnreserved,
        recommendedValue: 150,
        suggestions: [
          'Reduce mana reservation slightly',
          'Consider increasing mana pool or regeneration',
        ],
        location: 'Gear & Skills',
      });
    }

    // Check mana regeneration for caster builds (if mana costs are significant)
    if (manaRegen > 0 && manaRegen < 50 && manaUnreserved > 100) {
      recommendations.push({
        severity: 'info',
        category: 'mana',
        title: 'Low Mana Regeneration',
        description: `${manaRegen.toFixed(1)} mana/s regeneration may be insufficient for sustained casting.`,
        currentValue: manaRegen,
        recommendedValue: 100,
        suggestions: [
          'Allocate mana regeneration nodes',
          'Add mana regeneration to gear',
          'Consider a mana flask for long fights',
        ],
        location: 'Gear & Tree',
      });
    }
  }

  private validateAccuracy(
    stats: ValidationStats,
    criticalIssues: ValidationIssue[],
    warnings: ValidationIssue[]
  ): void {
    // Get accuracy stats (works with both Lua stats object and Map from XML)
    const getAccuracy = (key: string): number => statValue(stats, key) ?? 0;

    const hitChance = getAccuracy('HitChance');
    const accuracy = getAccuracy('Accuracy');

    // Skip if no accuracy data (likely a spell build)
    if (hitChance === 0 && accuracy === 0) {
      return;
    }

    // Check hit chance for attack builds
    if (hitChance > 0) {
      if (hitChance < 85) {
        criticalIssues.push({
          severity: 'critical',
          category: 'accuracy',
          title: 'Very Low Hit Chance',
          description: `${hitChance.toFixed(1)}% chance to hit means you miss ${(100 - hitChance).toFixed(1)}% of attacks. This severely reduces your DPS.`,
          currentValue: hitChance,
          recommendedValue: 95,
          suggestions: [
            'Add accuracy to gear (gloves, helmet, jewelry)',
            'Allocate accuracy nodes on the passive tree',
            'Consider using a "Hits can\'t be Evaded" weapon',
          ],
          location: 'Gear & Tree',
        });
      } else if (hitChance < 90) {
        warnings.push({
          severity: 'warning',
          category: 'accuracy',
          title: 'Low Hit Chance',
          description: `${hitChance.toFixed(1)}% chance to hit is below the recommended 95%+.`,
          currentValue: hitChance,
          recommendedValue: 95,
          suggestions: [
            'Add more accuracy to gear',
            'Allocate nearby accuracy nodes',
          ],
          location: 'Gear & Tree',
        });
      }
    }
  }

  private calculateScore(
    criticalIssues: ValidationIssue[],
    warnings: ValidationIssue[],
    recommendations: ValidationIssue[]
  ): number {
    // Start at 10 (perfect)
    let score = 10;

    // Each critical issue removes 3 points
    score -= criticalIssues.length * 3;

    // Each warning removes 1 point
    score -= warnings.length * 1;

    // Each recommendation removes 0.25 points
    score -= recommendations.length * 0.25;

    // Clamp to 0-10
    return Math.max(0, Math.min(10, score));
  }

  private generateSummary(
    score: number
  ): string {
    if (score >= 9) {
      return 'Build is in excellent shape! Only minor improvements possible.';
    } else if (score >= 7) {
      return 'Build is solid but has some issues to address.';
    } else if (score >= 5) {
      return 'Build has notable problems that should be fixed before endgame content.';
    } else if (score >= 3) {
      return 'Build has serious issues that will make it struggle in maps.';
    } else {
      return 'Build has critical problems that must be fixed. It is not viable for endgame in its current state.';
    }
  }

  /**
   * Format validation results for display
   */
  formatValidation(validation: BuildValidation): string {
    let output = '=== Build Validation Report ===\n\n';

    output += `Overall Score: ${validation.overallScore.toFixed(1)}/10\n`;
    output += `Status: ${validation.summary}\n\n`;

    // Critical Issues
    if (validation.criticalIssues.length > 0) {
      output += `=== Critical Issues (${validation.criticalIssues.length}) ===\n`;
      for (const issue of validation.criticalIssues) {
        output += this.formatIssue(issue, '❌');
      }
      output += '\n';
    }

    // Warnings
    if (validation.warnings.length > 0) {
      output += `=== Warnings (${validation.warnings.length}) ===\n`;
      for (const issue of validation.warnings) {
        output += this.formatIssue(issue, '⚠️');
      }
      output += '\n';
    }

    // Recommendations
    if (validation.recommendations.length > 0) {
      output += `=== Recommendations (${validation.recommendations.length}) ===\n`;
      for (const issue of validation.recommendations) {
        output += this.formatIssue(issue, '💡');
      }
      output += '\n';
    }

    if (validation.isValid && validation.warnings.length === 0 && validation.recommendations.length === 0) {
      output += '✅ No issues found! Build looks great!\n';
    }

    return output;
  }

  private formatIssue(issue: ValidationIssue, icon: string): string {
    let output = `\n${icon} ${issue.title}\n`;
    output += `   ${issue.description}\n`;

    if (issue.currentValue !== undefined && issue.recommendedValue !== undefined) {
      output += `   Current: ${issue.currentValue} | Recommended: ${issue.recommendedValue}\n`;
    }

    if (issue.suggestions.length > 0) {
      output += `   Suggestions:\n`;
      for (const suggestion of issue.suggestions) {
        output += `   → ${suggestion}\n`;
      }
    }

    return output;
  }
}
