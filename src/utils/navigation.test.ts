import { describe, expect, it } from 'vitest';
import type { OSRMRoute, OSRMStep } from '../types/routing';
import { distanceToRoute, getDistanceAlongStep } from './navigation';

function createStep(coordinates: [number, number][]): OSRMStep {
  return {
    distance: 222,
    duration: 20,
    geometry: { type: 'LineString', coordinates },
    name: '測試道路',
    mode: 'driving',
    maneuver: {
      type: 'turn',
      modifier: 'right',
      location: coordinates[0],
      bearing_before: 0,
      bearing_after: 90,
    },
    intersections: [],
  };
}

function routeWithGeometry(coordinates: [number, number][]): OSRMRoute {
  return {
    distance: 0,
    duration: 0,
    geometry: { type: 'LineString', coordinates },
    weight_name: 'routability',
    weight: 0,
    legs: [{ distance: 0, duration: 0, summary: '', weight: 0, steps: [] }],
  };
}

describe('getDistanceAlongStep', () => {
  it('returns the distance remaining along a straight step', () => {
    const step = createStep([[0, 0], [0, 0.002]]);

    expect(getDistanceAlongStep(step, { lat: 0.001, lng: 0 })).toBeCloseTo(111, 0);
  });

  it('follows the route geometry instead of using direct distance', () => {
    const step = createStep([[0, 0], [0, 0.001], [0.001, 0.001]]);

    expect(getDistanceAlongStep(step, { lat: 0.0005, lng: 0 })).toBeCloseTo(167, 0);
  });

  it('falls back to the maneuver location without usable geometry', () => {
    const step = createStep([[0, 0.001]]);

    expect(getDistanceAlongStep(step, { lat: 0, lng: 0 })).toBeCloseTo(111, 0);
  });
});

describe('distanceToRoute', () => {
  // Route geometry coordinates are [lng, lat]; the point is (lat, lng).
  const eastWest = routeWithGeometry([[0, 0], [0.002, 0]]); // along the equator

  it('returns ~0 when the point is on the route', () => {
    expect(distanceToRoute(0, 0.001, eastWest)).toBeLessThan(1);
  });

  it('returns the distance to a parallel line', () => {
    // 0.0009° latitude north of the route ≈ 100 m.
    const d = distanceToRoute(0.0009, 0.001, eastWest);
    expect(d).toBeGreaterThan(90);
    expect(d).toBeLessThan(110);
  });

  it('returns 0 without usable geometry', () => {
    const empty = routeWithGeometry([[0, 0]]);
    expect(distanceToRoute(0, 0, empty)).toBe(0);
  });
});
