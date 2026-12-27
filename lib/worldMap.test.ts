import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from './utils';
import { buildVectorBorders } from './worldMap';

describe('latLonToVec3', () => {
  it('places every coordinate on the sphere of the given radius', () => {
    for (const [lat, lon] of [
      [0, 0],
      [51.5, -0.12],
      [-33.9, 151.2],
      [90, 45],
      [-90, -120],
    ]) {
      const [x, y, z] = latLonToVec3(lat, lon, 2.5);
      expect(Math.hypot(x, y, z)).toBeCloseTo(2.5, 6);
    }
  });

  it('puts the poles on the Y axis regardless of longitude', () => {
    const [x1, y1, z1] = latLonToVec3(90, 0, 1);
    const [x2, y2, z2] = latLonToVec3(90, 180, 1);
    expect(Math.abs(x1)).toBeLessThan(1e-9);
    expect(Math.abs(z1)).toBeLessThan(1e-9);
    expect(y1).toBeCloseTo(1, 9);
    expect(x2).toBeCloseTo(x1, 9);
    expect(y2).toBeCloseTo(y1, 9);
    expect(z2).toBeCloseTo(z1, 9);
  });
});

describe('buildVectorBorders', () => {
  it('builds coastline and border segments lying on the sphere', () => {
    const radius = 1.003;
    const { coastlines, borders } = buildVectorBorders(radius);

    for (const positions of [coastlines, borders]) {
      expect(positions.length).toBeGreaterThan(0);
      // Segment endpoints come in xyz pairs.
      expect(positions.length % 6).toBe(0);
      for (let i = 0; i < positions.length; i += 3) {
        const len = Math.hypot(positions[i], positions[i + 1], positions[i + 2]);
        expect(len).toBeCloseTo(radius, 4);
      }
    }
  });

  it('scales every point with the requested radius', () => {
    const small = buildVectorBorders(1);
    const large = buildVectorBorders(3);
    expect(large.coastlines.length).toBe(small.coastlines.length);
    expect(large.coastlines[0]).toBeCloseTo(small.coastlines[0] * 3, 6);
  });
});
