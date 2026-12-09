import { describe, it, expect } from '@jest/globals';
import { rankStats } from '../../src/handlers/poe2TradeHandlers.js';
import type { TradeStatEntry } from '../../src/services/poe2TradeClient.js';

// A slice of /api/trade2/data/stats, enough to exercise the ranking rules.
const stats: TradeStatEntry[] = [
  { id: 'explicit.stat_3372524247', text: '#% to Fire Resistance', type: 'explicit', group: 'explicit' },
  { id: 'explicit.stat_38301299', text: '#% to Fire Resistance while on Low Life', type: 'explicit', group: 'explicit' },
  { id: 'pseudo.pseudo_total_fire_resistance', text: '+#% total to Fire Resistance', type: 'pseudo', group: 'pseudo' },
  { id: 'explicit.stat_3299347043', text: '# to maximum Life', type: 'explicit', group: 'explicit' },
  { id: 'pseudo.pseudo_total_life', text: '+# total maximum Life', type: 'pseudo', group: 'pseudo' },
  { id: 'implicit.stat_3372524247', text: '#% to Fire Resistance', type: 'implicit', group: 'implicit' },
];

describe('PoE2 trade stat lookup', () => {
  it('matches text with numbers and signs the way the item shows it', () => {
    expect(rankStats(stats, '+30% to Fire Resistance')[0].id).toBe('explicit.stat_3372524247');
  });

  it('prefers the pseudo total when the text asks for a total', () => {
    expect(rankStats(stats, 'total fire resistance')[0].id).toBe('pseudo.pseudo_total_fire_resistance');
  });

  it('prefers pseudo over explicit on a loose match', () => {
    expect(rankStats(stats, 'maximum life')[0].id).toBe('pseudo.pseudo_total_life');
  });

  it('ranks explicit above implicit for the same text', () => {
    const ids = rankStats(stats, '#% to Fire Resistance').map((e) => e.id);
    expect(ids.indexOf('explicit.stat_3372524247')).toBeLessThan(ids.indexOf('implicit.stat_3372524247'));
  });

  it('returns nothing for unrelated text', () => {
    expect(rankStats(stats, 'movement speed')).toEqual([]);
  });
});
