import { describe, it, expect } from 'vitest';
import {
  roadBearing,
  findNearestRoad,
  findNearestMatchingRoad,
  bestSegmentOnRoad,
  chooseStickyMatch,
  getDirection,
  roadHeadingDifference,
  snapToRoad,
} from './lanes';
import type { Road, RoadMatch } from '../types/roads';

describe('lanes utils', () => {
  describe('roadBearing', () => {
    it('calculates bearing from first to last point', () => {
      const road = {
        path: [
          [0, 0],
          [1, 0],
        ] as [number, number][],
      };
      const bearing = roadBearing(road);
      expect(bearing).toBeCloseTo(0, 0); // North
    });

    it('handles multi-segment roads', () => {
      const road = {
        path: [
          [0, 0],
          [0.5, 0],
          [1, 0],
        ] as [number, number][],
      };
      const bearing = roadBearing(road);
      expect(bearing).toBeCloseTo(0, 0); // Still overall north
    });

    it('calculates east bearing', () => {
      const road = {
        path: [
          [0, 0],
          [0, 1],
        ] as [number, number][],
      };
      const bearing = roadBearing(road);
      expect(bearing).toBeCloseTo(90, 0); // East
    });
  });

  describe('findNearestRoad', () => {
    const roads: Road[] = [
      {
        id: 'road-a',
        name: 'Road A',
        path: [
          [0, 0],
          [1, 0],
        ],
        lanesForward: [],
        lanesBackward: [],
        highway: 'primary',
        oneway: false,
        length: 1000,
      },
      {
        id: 'road-b',
        name: 'Road B',
        path: [
          [0, 1],
          [1, 1],
        ],
        lanesForward: [],
        lanesBackward: [],
        highway: 'primary',
        oneway: false,
        length: 1000,
      },
    ];

    it('finds the nearest road', () => {
      const match = findNearestRoad(0.1, 0, roads);
      expect(match).not.toBeNull();
      expect(match?.road.name).toBe('Road A');
    });

    it('returns segment index', () => {
      const match = findNearestRoad(0.5, 0, roads);
      expect(match?.segmentIndex).toBe(0);
    });

    it('returns distance', () => {
      const match = findNearestRoad(0.5, 0, roads);
      expect(match?.distance).toBeGreaterThanOrEqual(0);
    });

    it('finds road B when closer', () => {
      const match = findNearestRoad(0.1, 1, roads);
      expect(match?.road.name).toBe('Road B');
    });

    it('returns null for empty road database', () => {
      const match = findNearestRoad(0, 0, []);
      expect(match).toBeNull();
    });

    it('handles multi-segment roads', () => {
      const multiSegmentRoads: Road[] = [
        {
          id: 'multi-road',
          name: 'Multi Road',
          path: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
          lanesForward: [],
          lanesBackward: [],
          highway: 'primary',
          oneway: false,
          length: 2000,
        },
      ];
      const match = findNearestRoad(1.5, 0, multiSegmentRoads);
      expect(match?.segmentIndex).toBe(1); // Second segment
    });
  });

  describe('getDirection', () => {
    const road: Road = {
      id: 'test-road',
      name: 'Test Road',
      path: [
        [0, 0],
        [1, 0],
      ], // North bearing (0°)
      lanesForward: [],
      lanesBackward: [],
      highway: 'primary',
      oneway: false,
      length: 1000,
    };

    const match = {
      road,
      segmentIndex: 0,
      distance: 10,
    };

    it('returns forward when heading matches road bearing', () => {
      expect(getDirection(match, 0)).toBe('forward'); // Same direction
      expect(getDirection(match, 10)).toBe('forward'); // Close to north
      expect(getDirection(match, 350)).toBe('forward'); // Close to north
    });

    it('returns forward within 90 degree threshold', () => {
      expect(getDirection(match, 45)).toBe('forward');
      expect(getDirection(match, 90)).toBe('forward');
      expect(getDirection(match, 315)).toBe('forward'); // -45°
    });

    it('returns backward when heading is opposite', () => {
      expect(getDirection(match, 180)).toBe('backward'); // Opposite
      expect(getDirection(match, 135)).toBe('backward');
      expect(getDirection(match, 225)).toBe('backward');
    });

    it('handles wrap-around at 360/0 degrees', () => {
      expect(getDirection(match, 359)).toBe('forward');
      expect(getDirection(match, 1)).toBe('forward');
    });

    it('threshold is at 90 degrees', () => {
      expect(getDirection(match, 90)).toBe('forward');
      expect(getDirection(match, 91)).toBe('backward');
      expect(getDirection(match, 270)).toBe('forward');
      expect(getDirection(match, 269)).toBe('backward');
    });
  });

  describe('findNearestMatchingRoad', () => {
    const northRoad: Road = {
      id: 'north-road',
      name: 'North Road',
      path: [
        [0, 0.001],
        [1, 0.001],
      ],
      lanesForward: [],
      lanesBackward: [],
      highway: 'primary',
      oneway: false,
      length: 1000,
    };
    const eastRoad: Road = {
      ...northRoad,
      id: 'east-road',
      name: 'East Road',
      path: [
        [0, 0],
        [0, 1],
      ],
    };

    it('selects a farther road when only it matches the heading', () => {
      const match = findNearestMatchingRoad(
        0,
        0,
        [eastRoad, northRoad],
        0,
        20
      );
      expect(match?.road.name).toBe('North Road');
    });

    it('excludes roads outside the heading tolerance', () => {
      expect(findNearestMatchingRoad(0, 0, [eastRoad], 0, 20)).toBeNull();
    });

    it('excludes the opposite direction of a one-way road', () => {
      const oneWayRoad = { ...northRoad, oneway: true };
      expect(
        findNearestMatchingRoad(0, 0, [oneWayRoad], 180, 20)
      ).toBeNull();
    });
  });

  describe('roadHeadingDifference', () => {
    const road: Road = {
      id: 'heading-road',
      name: 'Heading Road',
      path: [
        [0, 0],
        [1, 0],
      ],
      lanesForward: [],
      lanesBackward: [],
      highway: 'primary',
      oneway: false,
      length: 1000,
    };

    const match = { road, segmentIndex: 0, distance: 0 };

    it('uses the closest direction for a two-way road', () => {
      expect(roadHeadingDifference(match, 20)).toBeCloseTo(20);
      expect(roadHeadingDifference(match, 340)).toBeCloseTo(20);
      expect(roadHeadingDifference(match, 200)).toBeCloseTo(20);
    });

    it('respects the travel direction of a one-way road', () => {
      const oneWayMatch = { ...match, road: { ...road, oneway: true } };
      expect(roadHeadingDifference(oneWayMatch, 20)).toBeCloseTo(20);
      expect(roadHeadingDifference(oneWayMatch, 180)).toBeCloseTo(180);
    });

    it('reverses the allowed direction for a reversed one-way road', () => {
      const reversedMatch = {
        ...match,
        road: { ...road, oneway: true, reversed: true },
      };
      expect(roadHeadingDifference(reversedMatch, 200)).toBeCloseTo(20);
      expect(roadHeadingDifference(reversedMatch, 0)).toBeCloseTo(180);
    });
  });

  describe('snapToRoad', () => {
    // Road path coordinates are [lat, lng]: a north-south line at lng 0.
    const road: Road = {
      id: 'snap-road',
      name: 'Snap Road',
      path: [
        [0, 0],
        [0.002, 0],
      ],
      lanesForward: [],
      lanesBackward: [],
      highway: 'primary',
      oneway: false,
      length: 200,
    };
    const match: RoadMatch = { road, segmentIndex: 0, distance: 100 };

    it('projects a point beside the road onto the segment', () => {
      // ~100 m east of the road (0.0009° lng), halfway up (lat 0.001).
      const snapped = snapToRoad(0.001, 0.0009, match);
      expect(snapped.lat).toBeCloseTo(0.001, 6);
      expect(snapped.lng).toBeCloseTo(0, 6);
    });

    it('clamps to the segment endpoint beyond the road', () => {
      const snapped = snapToRoad(0.005, 0.0005, match);
      expect(snapped.lat).toBeCloseTo(0.002, 6);
      expect(snapped.lng).toBeCloseTo(0, 6);
    });

    it('returns the raw point when the segment is missing', () => {
      const badMatch: RoadMatch = { road: { ...road, path: [[0, 0]] }, segmentIndex: 0, distance: 5 };
      expect(snapToRoad(0.001, 0.0009, badMatch)).toEqual({ lat: 0.001, lng: 0.0009 });
    });
  });

  describe('bestSegmentOnRoad', () => {
    // Two parallel north-south roads at lng 0 and lng 1.
    const roadA: Road = {
      id: 'a',
      name: 'A',
      path: [[0, 0], [1, 0]],
      lanesForward: [], lanesBackward: [], highway: 'primary', oneway: false, length: 1000,
    };

    it('returns the best heading-filtered segment on the road', () => {
      // Heading north (0) matches the segment; point on the road.
      const seg = bestSegmentOnRoad(0.1, 0, roadA, 0, 20);
      expect(seg).not.toBeNull();
      expect(seg!.road.id).toBe('a');
      expect(seg!.distance).toBeLessThan(1);
    });

    it('returns null when the heading does not match the road', () => {
      // Heading east (90) is perpendicular to the north-south road.
      expect(bestSegmentOnRoad(0.1, 0, roadA, 90, 20)).toBeNull();
    });
  });

  describe('chooseStickyMatch', () => {
    const roadA: Road = {
      id: 'a', name: 'A', path: [[0, 0], [1, 0]],
      lanesForward: [], lanesBackward: [], highway: 'primary', oneway: false, length: 1000,
    };
    const roadB: Road = {
      id: 'b', name: 'B', path: [[0, 0], [1, 0]],
      lanesForward: [], lanesBackward: [], highway: 'primary', oneway: false, length: 1000,
    };
    const onA: RoadMatch = { road: roadA, segmentIndex: 0, distance: 20 };
    const onB: RoadMatch = { road: roadB, segmentIndex: 0, distance: 12 };

    it('returns nearest when there is no current road', () => {
      expect(chooseStickyMatch(null, onB, null, 15)).toBe(onB);
    });

    it('stays on the current road when the nearest different road is within the margin', () => {
      // onA=20m, onB=12m -> onB is closer by 8m, which is < 15m margin -> stay on A.
      expect(chooseStickyMatch(roadA, onB, onA, 15)).toBe(onA);
    });

    it('switches to the nearest road when it is clearly better', () => {
      // onA=20m, onB=4m -> onB closer by 16m, > 15m margin -> switch.
      const onBFar: RoadMatch = { road: roadB, segmentIndex: 0, distance: 4 };
      expect(chooseStickyMatch(roadA, onBFar, onA, 15)).toBe(onBFar);
    });

    it('returns nearest when the current road no longer matches (onCurrent null)', () => {
      expect(chooseStickyMatch(roadA, onB, null, 15)).toBe(onB);
    });

    it('returns nearest when nearest is on the current road', () => {
      expect(chooseStickyMatch(roadA, onA, onA, 15)).toBe(onA);
    });
  });
});
