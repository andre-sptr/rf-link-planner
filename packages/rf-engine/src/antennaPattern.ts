import { toDegrees, toRadians } from './geodesy.js';
import type { AntennaPattern } from './types.js';

// Pattern shapes mirror AntennaLab 3D (3d-antenna/src/lib/antennaPhysics.ts) so both
// tools give the same off-axis loss. Keep the two in step.
const MIN_FIELD = 0.004;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** First-order Bessel function of the first kind, J1(x). */
function besselJ1(x: number): number {
  const ax = Math.abs(x);
  if (ax < 8) {
    const y = x * x;
    const num =
      x *
      (72362614232.0 +
        y *
          (-7895059235.0 +
            y *
              (242396853.1 +
                y * (-2972611.439 + y * (15704.4826 + y * -30.16036606)))));
    const den =
      144725228442.0 +
      y *
        (2300535178.0 +
          y * (18583304.74 + y * (99447.43394 + y * (376.9991397 + y))));
    return num / den;
  }
  const z = 8 / ax;
  const y = z * z;
  const xx = ax - 2.356194491;
  const p =
    1 +
    y *
      (0.183105e-2 +
        y * (-0.3516396496e-4 + y * (0.2457520174e-5 + y * -0.240337019e-6)));
  const q =
    0.04687499995 +
    y *
      (-0.2002690873e-3 +
        y * (0.8449199096e-5 + y * (-0.88228987e-6 + y * 0.105787412e-6)));
  const ans =
    Math.sqrt(0.636619772 / ax) * (Math.cos(xx) * p - z * Math.sin(xx) * q);
  return x < 0 ? -ans : ans;
}

/** Normalized field (0..1) for a unit direction in the antenna frame: +x boresight, +y up. */
function patternField(
  pattern: AntennaPattern,
  gainDbi: number,
  lx: number,
  ly: number,
  lz: number,
): number {
  const cosTheta = clamp(ly, -1, 1);
  const sinTheta = Math.hypot(lx, lz);
  const psi = Math.acos(clamp(lx, -1, 1));

  switch (pattern.type) {
    case 'dipole':
    case 'omni': {
      if (sinTheta < 1e-4) return 0;
      const element = Math.abs(Math.cos((Math.PI / 2) * cosTheta) / sinTheta);
      if (pattern.type === 'dipole') return clamp(element, 0, 1);
      const count = Math.max(
        2,
        Math.round(Math.pow(10, (gainDbi - 2.15) / 10) + 0.5),
      );
      const psiArray = (Math.PI / 2) * cosTheta;
      const denom = Math.sin(psiArray);
      const array =
        Math.abs(denom) < 1e-5
          ? 1
          : Math.abs(Math.sin(count * psiArray) / (count * denom));
      return clamp(element * array, 0, 1);
    }

    case 'yagi': {
      const extraGain = Math.max(0, gainDbi - 7);
      const backFloor = Math.pow(10, -(14 + extraGain) / 20);
      const main = Math.pow(Math.max(0, Math.cos(psi / 2)), 1.6 + extraGain * 0.55);
      const sidelobe =
        psi > Math.PI / 3
          ? 0.14 * Math.abs(Math.sin(psi * 2.5)) * Math.sin(psi)
          : 0;
      return clamp(Math.max(backFloor, main + sidelobe), 0, 1);
    }

    case 'patch': {
      if (lx < 0) return clamp(0.08 * (0.35 + 0.65 * (1 + lx)), 0, 1);
      const q = 1.1 + Math.max(0, gainDbi - 6) * 0.35;
      return clamp(Math.max(0.08, Math.pow(lx, q * 0.7)), 0, 1);
    }

    case 'dish': {
      const backFloor = 0.035;
      if (lx <= 0) return backFloor;
      // G = 0.6 * ka^2 for a circular aperture at 60% efficiency.
      const ka = Math.sqrt(Math.pow(10, gainDbi / 10) / 0.6);
      const u = ka * Math.sin(psi);
      const airy = u < 1e-4 ? 1 : Math.abs((2 * besselJ1(u)) / u);
      return clamp(Math.max(backFloor, airy), 0, 1);
    }

    case 'sector': {
      const azDeg = toDegrees(Math.atan2(lz, lx));
      const elDeg = toDegrees(Math.asin(cosTheta));
      const azRatio = azDeg / ((pattern.sectorBeamwidthDeg ?? 90) / 2);
      let azGain = Math.pow(10, -0.15 * azRatio * azRatio);
      if (Math.abs(azDeg) > 95) azGain = Math.max(0.06, azGain);

      const elHpbw = Math.max(6.5, 16 - (gainDbi - 12) * 1.3);
      const uEl = (elDeg / (elHpbw * 0.5)) * 1.39156;
      const elSinc = Math.abs(uEl) < 1e-4 ? 1 : Math.abs(Math.sin(uEl) / uEl);
      return clamp(Math.max(0.05, azGain * Math.max(0.05, elSinc)), 0, 1);
    }
  }
}

/** AntennaLab azimuth starts at east (+X) and runs clockwise. LinkSight bearings start at north. */
export function antennaLabAzimuthToBearing(azimuthDeg: number): number {
  return (((azimuthDeg + 90) % 360) + 360) % 360;
}

/**
 * Loss (dB, >= 0) relative to peak gain toward a true bearing and elevation angle
 * (positive above the horizon). Capped near 48 dB, as in AntennaLab.
 */
export function calculatePatternLossDb(
  pattern: AntennaPattern,
  gainDbi: number,
  bearingDeg: number,
  elevationDeg: number,
): number {
  const offset = toRadians(bearingDeg - pattern.azimuthDeg);
  const el = toRadians(elevationDeg);
  const tilt = toRadians(pattern.downtiltDeg);

  const x = Math.cos(el) * Math.cos(offset);
  const y = Math.sin(el);
  const z = Math.cos(el) * Math.sin(offset);

  const field = patternField(
    pattern,
    gainDbi,
    x * Math.cos(tilt) - y * Math.sin(tilt),
    x * Math.sin(tilt) + y * Math.cos(tilt),
    z,
  );
  return Math.max(0, -20 * Math.log10(Math.max(field, MIN_FIELD)));
}
