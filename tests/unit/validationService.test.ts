import { describe, it, expect, beforeEach } from '@jest/globals';
import { ValidationService } from '../../src/services/validationService.js';
import type { PoBBuild, FlaskAnalysis } from '../../src/types.js';

describe('ValidationService', () => {
  let validationService: ValidationService;

  beforeEach(() => {
    validationService = new ValidationService();
  });

  describe('validateBuild', () => {
    it('should detect low fire resistance', () => {
      const build: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '50' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'Life', value: '5000' },
          ],
        },
      };

      const validation = validationService.validateBuild(build, null);
      expect(validation.criticalIssues.length).toBeGreaterThan(0);
      expect(validation.criticalIssues[0].title).toContain('Fire Resistance');
      expect(validation.criticalIssues[0].currentValue).toBe(50);
      expect(validation.criticalIssues[0].recommendedValue).toBe(75);
    });

    it('should flag over-reserved Spirit (PoE2)', () => {
      const build: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '75' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'Spirit', value: '244' },
            { stat: 'SpiritUnreserved', value: '-216' },
          ],
        },
      };

      const validation = validationService.validateBuild(build, null);
      const spiritIssue = validation.criticalIssues.find(i => i.category === 'spirit');
      expect(spiritIssue).toBeDefined();
      expect(spiritIssue?.currentValue).toBe(-216);
      expect(spiritIssue?.description).toContain('reserve 460 Spirit');
    });

    it('does not flag Spirit that fits', () => {
      const build: PoBBuild = {
        Build: { level: '90', PlayerStat: [{ stat: 'Spirit', value: '100' }, { stat: 'SpiritUnreserved', value: '0' }] },
      };
      const validation = validationService.validateBuild(build, null);
      expect(validation.criticalIssues.find(i => i.category === 'spirit')).toBeUndefined();
    });

    it('should detect ES builds correctly', () => {
      const build: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '75' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'Life', value: '1000' }, // Low life
            { stat: 'EnergyShield', value: '7000' }, // High ES = ES build
          ],
        },
      };

      const validation = validationService.validateBuild(build, null);
      // Should NOT flag life as too low (it's an ES build)
      const lifeIssue = validation.criticalIssues.find(i => i.title.includes('Life Pool'));
      expect(lifeIssue).toBeUndefined();

      // Should be valid since ES is good
      const esIssue = validation.criticalIssues.find(i => i.title.includes('Energy Shield'));
      expect(esIssue).toBeUndefined();
    });

    it('should warn about negative chaos resistance', () => {
      const build: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '75' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'ChaosResist', value: '-30' }, // Negative!
            { stat: 'Life', value: '6000' },
          ],
        },
      };

      const validation = validationService.validateBuild(build, null);
      const chaosIssue = validation.warnings.find(i => i.title.includes('Chaos'));
      expect(chaosIssue).toBeDefined();
      expect(chaosIssue?.currentValue).toBe(-30);
    });

    it('should calculate score correctly', () => {
      const perfectBuild: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '75' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'ChaosResist', value: '20' },
            { stat: 'Life', value: '6000' },
          ],
        },
      };

      const flaskAnalysis: FlaskAnalysis = {
        totalFlasks: 5,
        activeFlasks: 1,
        flasks: [],
        flaskTypes: { life: 1, mana: 0, hybrid: 0, utility: 4 },
        hasBleedImmunity: true,
        hasFreezeImmunity: true,
        hasPoisonImmunity: true,
        hasCurseImmunity: false,
        uniqueFlasks: [],
        warnings: [],
        recommendations: [],
      };

      const validation = validationService.validateBuild(perfectBuild, flaskAnalysis);
      expect(validation.overallScore).toBeGreaterThanOrEqual(8);
      expect(validation.isValid).toBe(true);
    });

    it('should give low score for broken build', () => {
      const brokenBuild: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '30' }, // Low
            { stat: 'ColdResist', value: '40' }, // Low
            { stat: 'LightningResist', value: '50' }, // Low
            { stat: 'Life', value: '2500' }, // Very low
          ],
        },
      };

      const flaskAnalysis: FlaskAnalysis = {
        totalFlasks: 3,
        activeFlasks: 0,
        flasks: [],
        flaskTypes: { life: 0, mana: 0, hybrid: 0, utility: 3 },
        hasBleedImmunity: false,
        hasFreezeImmunity: false,
        hasPoisonImmunity: false,
        hasCurseImmunity: false,
        uniqueFlasks: [],
        warnings: [],
        recommendations: [],
      };

      const validation = validationService.validateBuild(brokenBuild, flaskAnalysis);
      expect(validation.overallScore).toBeLessThan(3);
      expect(validation.isValid).toBe(false);
      // Three uncapped elemental resistances (PoE2 has no level-based life target).
      expect(validation.criticalIssues.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('formatValidation', () => {
    it('should format validation output', () => {
      const build: PoBBuild = {
        Build: {
          level: '90',
          PlayerStat: [
            { stat: 'FireResist', value: '50' },
            { stat: 'ColdResist', value: '75' },
            { stat: 'LightningResist', value: '75' },
            { stat: 'Life', value: '5000' },
          ],
        },
      };

      const validation = validationService.validateBuild(build, null);
      const formatted = validationService.formatValidation(validation);

      expect(formatted).toContain('Build Validation Report');
      expect(formatted).toContain('Overall Score:');
      expect(formatted).toContain('Critical Issues');
      expect(formatted).toContain('Fire Resistance');
      expect(formatted).toContain('❌');
      expect(formatted).toContain('Suggestions:');
    });
  });
});
