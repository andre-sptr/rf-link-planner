import { describe, expect, it } from 'vitest';
import {
  DEMO_SCENARIOS,
  analyzeHop,
  antennaLabAzimuthToBearing,
  calculatePatternLossDb,
  cloneScenario,
  type AntennaPattern,
  type LinkScenario,
} from '../src/index.js';

const sector: AntennaPattern = {
  type: 'sector',
  azimuthDeg: 90,
  downtiltDeg: 0,
  sectorBeamwidthDeg: 65,
};

/** TX at the equator with RX about 11 km due east, flat ground and equal masts. */
function eastLink(): LinkScenario {
  const s = cloneScenario(DEMO_SCENARIOS[0]!);
  s.tx.coords = { lat: 0, lng: 110 };
  s.rx.coords = { lat: 0, lng: 110.1 };
  s.tx.antennaHeightM = 60;
  s.rx.antennaHeightM = 60;
  s.tx.antennaGainDbi = 15;
  return s;
}

function analyze(s: LinkScenario, ground = Array.from({ length: 40 }, () => 0)) {
  return analyzeHop('direct', 'East', s.tx, s.rx, ground, s.propagation);
}

describe('directional antenna pattern', () => {
  it('converts AntennaLab azimuth (0 = east, clockwise) to a compass bearing', () => {
    expect(antennaLabAzimuthToBearing(0)).toBe(90);
    expect(antennaLabAzimuthToBearing(90)).toBe(180);
    expect(antennaLabAzimuthToBearing(270)).toBe(0);
    expect(antennaLabAzimuthToBearing(360)).toBe(90);
  });

  it('has no loss on boresight and 3 dB at the sector half-beamwidth', () => {
    expect(calculatePatternLossDb(sector, 15, 90, 0)).toBeCloseTo(0, 6);
    expect(calculatePatternLossDb(sector, 15, 122.5, 0)).toBeCloseTo(3, 1);
    expect(calculatePatternLossDb(sector, 15, 57.5, 0)).toBeCloseTo(3, 1);
    expect(calculatePatternLossDb(sector, 15, 270, 0)).toBeGreaterThan(20);
  });

  it('uses positive downtilt as below the horizon', () => {
    const tilted = { ...sector, downtiltDeg: 6 };
    expect(calculatePatternLossDb(tilted, 15, 90, -6)).toBeCloseTo(0, 6);
    expect(calculatePatternLossDb(tilted, 15, 90, 6)).toBeGreaterThan(3);
  });

  it('keeps omni and dipole independent of azimuth at zero tilt', () => {
    for (const type of ['omni', 'dipole'] as const) {
      const p: AntennaPattern = { type, azimuthDeg: 0, downtiltDeg: 0 };
      for (const bearing of [0, 90, 180, 271]) {
        expect(calculatePatternLossDb(p, 6, bearing, 0)).toBeCloseTo(0, 6);
      }
    }
  });

  it('returns finite, non-negative loss for every type and direction', () => {
    for (const type of ['dipole', 'omni', 'yagi', 'patch', 'dish', 'sector'] as const) {
      for (const gain of [-10, 2.15, 15, 50]) {
        for (let b = 0; b < 360; b += 15) {
          for (const el of [-90, -15, 0, 15, 90]) {
            const loss = calculatePatternLossDb(
              { type, azimuthDeg: 37, downtiltDeg: 4 }, gain, b, el);
            expect(Number.isFinite(loss)).toBe(true);
            expect(loss).toBeGreaterThanOrEqual(0);
            expect(loss).toBeLessThanOrEqual(48);
          }
        }
      }
    }
  });

  it('leaves budgets without a pattern unchanged', () => {
    const hop = analyze(eastLink());
    expect(hop.txPatternLossDb).toBe(0);
    expect(hop.rxPatternLossDb).toBe(0);
    expect(hop.budgetItems.some((i) => i.id.endsWith('-pattern'))).toBe(false);
  });

  it('subtracts TX pattern loss from RSL, keeps peak EIRP and warns when off axis', () => {
    const base = analyze(eastLink());
    const s = eastLink();
    s.tx.antennaPattern = { ...sector, azimuthDeg: 0 };
    const hop = analyze(s);
    expect(hop.txPatternLossDb).toBeGreaterThan(15);
    expect(hop.eirpDbm).toBeCloseTo(base.eirpDbm, 9);
    expect(base.rslDbm - hop.rslDbm).toBeCloseTo(hop.txPatternLossDb, 9);
    expect(base.fadeMarginDb - hop.fadeMarginDb).toBeCloseTo(hop.txPatternLossDb, 9);
    expect(hop.budgetItems.find((i) => i.id === 'tx-pattern')?.valueDb)
      .toBeCloseTo(-hop.txPatternLossDb, 9);
    expect(hop.warnings.some((w) => /TX antenna/.test(w))).toBe(true);
  });

  it('keeps itemized budget entries adding up to RSL at both ends', () => {
    const s = eastLink();
    s.tx.antennaPattern = { ...sector, azimuthDeg: 110 };
    s.rx.antennaPattern = { ...sector, azimuthDeg: 300 };
    const hop = analyze(s);
    expect(hop.txPatternLossDb).toBeGreaterThan(0.5);
    expect(hop.rxPatternLossDb).toBeGreaterThan(0.5);
    const sum = hop.budgetItems
      .filter((i) => i.category !== 'summary' && i.id !== 'rx-sens')
      .reduce((acc, i) => acc + i.valueDb, 0);
    expect(sum).toBeCloseTo(hop.rslDbm, 6);
  });

  it('points the RX end along the reverse bearing', () => {
    const s = eastLink();
    s.rx.antennaPattern = { ...sector, azimuthDeg: 270 };
    expect(analyze(s).rxPatternLossDb).toBeLessThan(0.1);
    s.rx.antennaPattern = { ...sector, azimuthDeg: 90 };
    expect(analyze(s).rxPatternLossDb).toBeGreaterThan(15);
  });

  it('derives path elevation from ground, masts and earth curvature', () => {
    const flat = analyze(eastLink());
    // 11.12 km, k = 4/3: both ends look slightly below the local horizon.
    expect(flat.txElevationDeg).toBeCloseTo(-0.0375, 2);
    expect(flat.rxElevationDeg).toBeCloseTo(flat.txElevationDeg, 6);
    const ground = Array.from({ length: 40 }, (_, i) => 500 * (1 - i / 39));
    const down = analyze(eastLink(), ground);
    expect(down.txElevationDeg).toBeLessThan(-2);
    expect(down.rxElevationDeg).toBeGreaterThan(2);
  });
});
