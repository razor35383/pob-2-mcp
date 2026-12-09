import { describe, it, expect } from '@jest/globals';
import { handleOptimizeTree } from '../../src/handlers/optimizationHandlers.js';
import type { PoBLuaApiClient } from '../../src/pobLuaBridge.js';
import type { StatsExport } from '../../src/pobLuaBridge.js';

type OptContext = Parameters<typeof handleOptimizeTree>[0];
/** Partial bridge stand-in; handlers only touch the methods each fixture stubs. */
const stubClient = (impl: Partial<PoBLuaApiClient>) => impl as PoBLuaApiClient;

// Honesty regression: declared constraints must actually shape (or be
// honestly reported on) the result.

describe('handleOptimizeTree constraints', () => {
  const nearby = [
    { nodeId: 111, node: { name: 'Notable A', isNotable: true, stats: [] } },
    { nodeId: 222, node: { name: 'Protected Notable', isNotable: true, stats: [] } },
    { nodeId: 333, node: { name: 'Notable B', isNotable: true, stats: [] } },
  ];

  const context = (): OptContext => ({
    buildService: {
      readBuild: async () => { throw new Error('not on disk'); },
      parseAllocatedNodes: () => [],
      extractBuildVersion: () => '3_26',
    } as unknown as OptContext['buildService'],
    treeService: {
      getTreeData: async () => ({ nodes: new Map() }),
      findNearbyNodes: () => nearby,
    } as unknown as OptContext['treeService'],
    pobDirectory: '/nonexistent',
    getLuaClient: () => stubClient({
      loadBuildXml: async () => ({ ok: true }),
      getStats: async (): Promise<StatsExport> => ({ Life: 2800, EnergyShield: 500, TotalDPS: 9000, FireResist: 75, ColdResist: 75, LightningResist: 75 }),
      getTree: async () => ({ nodes: [1, 2, 3], ascendancyPointsUsed: 0, classId: 0, ascendClassId: 0, secondaryAscendClassId: 0, masteryEffects: {}, treeVersion: '3_26' }),
    }),
    ensureLuaClient: async () => {},
  });

  it('excludes protected nodes from recommendations', async () => {
    const result = await handleOptimizeTree(
      context(), '', 'balanced', 10, { protectedNodes: ['222'] },
    );
    const text = result.content[0].text;

    expect(text).toContain('Notable A');
    expect(text).toContain('Notable B');
    expect(text).not.toContain('Protected Notable');
    expect(text).toContain('1 matching suggestion(s) dropped');
  });

  it('reports minLife against current stats instead of echoing the constraint', async () => {
    const result = await handleOptimizeTree(
      context(), '', 'balanced', 10, { minLife: 3000 },
    );
    const text = result.content[0].text;

    expect(text).toContain('Min Life 3000');
    expect(text).toContain('NOT met by current build');
    expect(text).not.toContain('Constraints Applied');
  });

  it('says met when the current build already satisfies the minimum', async () => {
    const result = await handleOptimizeTree(
      context(), '', 'balanced', 10, { minLife: 1500 },
    );
    expect(result.content[0].text).toContain('met by current build');
  });
});
