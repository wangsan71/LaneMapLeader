import { useState, useCallback, useRef } from 'react';
import type { Road, RoadMatch } from '../types/roads';
import {
  bestSegmentOnRoad,
  chooseStickyMatch,
  findNearestMatchingRoad,
  matchedSegmentBearing,
  snapToRoad,
} from '../utils/lanes';
import { getRoads } from '../services/roads';

const MAX_DISTANCE = 80;
const MAX_HEADING_DIFFERENCE = 20;
// Within this distance (m) of the matched road, the position is snapped onto
// the road ("locked") so GPS noise does not push the marker elsewhere.
const SNAP_THRESHOLD = 25;
// Hysteresis margin (m): once on a road, stay on it unless another road is
// closer than the current one by more than this amount. Prevents the marker
// from jumping between parallel roads / opposite carriageways on GPS noise.
const STICK_MARGIN = 15;
// Direction hysteresis band (degrees, measured as |heading - segmentBearing|):
// flip forward<->backward only outside this band, so the lane display does
// not flicker near 90°.
const DIRECTION_FORWARD_MAX = 80;
const DIRECTION_BACKWARD_MIN = 100;

export function useRoadMatching() {
  const [match, setMatch] = useState<RoadMatch | null>(null);
  const [currentRoad, setCurrentRoad] = useState<Road | null>(null);
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');

  // Refs mirror the chosen road/direction so the update callback (which has
  // no deps) can read the latest values without a stale closure.
  const currentRoadRef = useRef<Road | null>(null);
  const directionRef = useRef<'forward' | 'backward'>('forward');

  const update = useCallback(
    (
      lat: number,
      lng: number,
      gpsHeading: number | null,
      deviceHeading: number | null
    ) => {
      const roads = getRoads();
      if (roads.length === 0) {
        setMatch(null);
        setCurrentRoad(null);
        currentRoadRef.current = null;
        return;
      }

      let effectiveHeading: number | null = null;

      if (gpsHeading !== null && !isNaN(gpsHeading) && gpsHeading >= 0) {
        effectiveHeading = gpsHeading;
      } else if (deviceHeading !== null && !isNaN(deviceHeading)) {
        effectiveHeading = deviceHeading;
      }

      if (effectiveHeading === null) {
        setMatch(null);
        setCurrentRoad(null);
        currentRoadRef.current = null;
        return;
      }

      const nearest = findNearestMatchingRoad(
        lat,
        lng,
        roads,
        effectiveHeading,
        MAX_HEADING_DIFFERENCE
      );
      // Best segment on the road we are currently locked to (if any).
      const onCurrent = currentRoadRef.current
        ? bestSegmentOnRoad(lat, lng, currentRoadRef.current, effectiveHeading, MAX_HEADING_DIFFERENCE)
        : null;
      // Sticky match: prefer to stay on the current road so GPS noise does
      // not make the position jump to another lane/road.
      const chosen = chooseStickyMatch(currentRoadRef.current, nearest, onCurrent, STICK_MARGIN);

      if (!chosen || chosen.distance > MAX_DISTANCE) {
        setMatch(null);
        setCurrentRoad(null);
        currentRoadRef.current = null;
        return;
      }

      // Direction with hysteresis (two-way roads only). One-way roads use
      // the road's declared direction.
      let dir: 'forward' | 'backward';
      if (chosen.road.oneway) {
        dir = chosen.road.reversed ? 'backward' : 'forward';
      } else {
        const segBearing = matchedSegmentBearing(chosen);
        let diff = Math.abs(effectiveHeading - segBearing);
        if (diff > 180) diff = 360 - diff;
        const prev = directionRef.current;
        if (prev === 'forward') {
          dir = diff >= DIRECTION_BACKWARD_MIN ? 'backward' : 'forward';
        } else if (prev === 'backward') {
          dir = diff <= DIRECTION_FORWARD_MAX ? 'forward' : 'backward';
        } else {
          dir = diff <= 90 ? 'forward' : 'backward';
        }
      }
      directionRef.current = dir;

      setMatch(chosen);
      setCurrentRoad(chosen.road);
      currentRoadRef.current = chosen.road;
      setDirection(dir);
    },
    []
  );

  // Lock a GPS point onto the current matched road when the match is close
  // enough; otherwise return the raw point unchanged.
  const snap = useCallback(
    (lat: number, lng: number): { lat: number; lng: number } => {
      if (!match || match.distance > SNAP_THRESHOLD) return { lat, lng };
      return snapToRoad(lat, lng, match);
    },
    [match]
  );

  return { match, currentRoad, direction, update, snap };
}
