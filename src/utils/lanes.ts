import type { Road, RoadMatch } from '../types/roads';
import {
  pointToSegmentDistance,
  bearing as calcBearing,
  normalizeAngle,
} from './geo';

export function roadBearing(road: { path: [number, number][] }): number {
  const p1 = road.path[0];
  const p2 = road.path[road.path.length - 1];
  return calcBearing(p1[0], p1[1], p2[0], p2[1]);
}

export function matchedSegmentBearing(match: RoadMatch): number {
  const p1 = match.road.path[match.segmentIndex];
  const p2 = match.road.path[match.segmentIndex + 1];
  return calcBearing(p1[0], p1[1], p2[0], p2[1]);
}

export function findNearestRoad(
  lat: number,
  lng: number,
  roadDatabase: Road[]
): RoadMatch | null {
  let best: RoadMatch | null = null;
  let minDist = Infinity;

  for (const road of roadDatabase) {
    for (let i = 0; i < road.path.length - 1; i++) {
      const p1 = road.path[i];
      const p2 = road.path[i + 1];
      const dist = pointToSegmentDistance(
        lat,
        lng,
        p1[0],
        p1[1],
        p2[0],
        p2[1]
      );
      if (dist < minDist) {
        minDist = dist;
        best = { road, segmentIndex: i, distance: dist };
      }
    }
  }

  return best;
}

// Best heading-filtered segment on a single road.
export function bestSegmentOnRoad(
  lat: number,
  lng: number,
  road: Road,
  heading: number,
  maxHeadingDifference: number
): RoadMatch | null {
  let best: RoadMatch | null = null;

  for (let i = 0; i < road.path.length - 1; i++) {
    const p1 = road.path[i];
    const p2 = road.path[i + 1];
    const match: RoadMatch = {
      road,
      segmentIndex: i,
      distance: pointToSegmentDistance(lat, lng, p1[0], p1[1], p2[0], p2[1]),
    };

    if (
      roadHeadingDifference(match, heading) <= maxHeadingDifference &&
      (!best || match.distance < best.distance)
    ) {
      best = match;
    }
  }

  return best;
}

export function findNearestMatchingRoad(
  lat: number,
  lng: number,
  roadDatabase: Road[],
  heading: number,
  maxHeadingDifference: number
): RoadMatch | null {
  let best: RoadMatch | null = null;

  for (const road of roadDatabase) {
    const onRoad = bestSegmentOnRoad(lat, lng, road, heading, maxHeadingDifference);
    if (onRoad && (!best || onRoad.distance < best.distance)) {
      best = onRoad;
    }
  }

  return best;
}

/**
 * Sticky/hysteresis match selection: prefer to stay on the current road so
 * GPS noise does not make the position jump to a nearby parallel road (or
 * the opposite-direction carriageway). Switch to the nearest road only when
 * it is clearly better than the current road by `stickMargin` meters, or when
 * the current road no longer matches (onCurrent is null).
 */
export function chooseStickyMatch(
  currentRoad: Road | null,
  nearest: RoadMatch | null,
  onCurrent: RoadMatch | null,
  stickMargin: number
): RoadMatch | null {
  if (!currentRoad || !onCurrent || !nearest) return nearest;
  if (nearest.road.id === currentRoad.id) return nearest;
  return onCurrent.distance <= nearest.distance + stickMargin ? onCurrent : nearest;
}

export function getDirection(
  match: RoadMatch,
  heading: number
): 'forward' | 'backward' {
  const rb = matchedSegmentBearing(match);
  let diff = Math.abs(heading - rb);
  if (diff > 180) diff = 360 - diff;
  return diff <= 90 ? 'forward' : 'backward';
}

/**
 * Project a GPS point onto the matched road segment, "locking" the position
 * onto the road so GPS noise does not push the marker to other places.
 * Uses a latitude-scaled planar projection, consistent with the rest of the
 * matching code. Falls back to the raw point when the segment is missing.
 */
export function snapToRoad(
  lat: number,
  lng: number,
  match: RoadMatch
): { lat: number; lng: number } {
  const p1 = match.road.path[match.segmentIndex];
  const p2 = match.road.path[match.segmentIndex + 1];
  if (!p1 || !p2) return { lat, lng };

  const [lat1, lng1] = p1;
  const [lat2, lng2] = p2;
  const scale = Math.cos((lat1 * Math.PI) / 180);
  const dx = (lng2 - lng1) * scale;
  const dy = lat2 - lat1;
  const px = (lng - lng1) * scale;
  const py = lat - lat1;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared));

  return {
    lat: lat1 + (lat2 - lat1) * t,
    lng: lng1 + (lng2 - lng1) * t,
  };
}

export function roadHeadingDifference(match: RoadMatch, heading: number): number {
  let rb = matchedSegmentBearing(match);

  if (match.road.oneway && match.road.reversed) {
    rb = normalizeAngle(rb + 180);
  }

  let diff = Math.abs(normalizeAngle(heading) - rb);
  if (diff > 180) diff = 360 - diff;

  return match.road.oneway ? diff : Math.min(diff, 180 - diff);
}

export const ICON_LIST = [
  'straight',
  'left',
  'right',
  'slight_left',
  'slight_right',
  'straight_left',
  'straight_right',
  'left_right',
  'straight_left_right',
  'u_turn',
  'uturn_left',
  'uturn_right',
  'merge_left',
  'merge_right',
];
