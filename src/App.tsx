import React, { useEffect, useCallback, useMemo, useState } from 'react';
import { Marker } from 'react-map-gl/maplibre';
import { NavigationProvider, useNavigationContext } from './context/NavigationContext';
import { MapView } from './components/map/MapView';
import { RoadLayer } from './components/map/RoadLayer';
import { RouteLayer } from './components/map/RouteLayer';
import { CurrentRoadLayer } from './components/map/CurrentRoadLayer';
import { GPSMarker } from './components/map/GPSMarker';
import { SearchBar } from './components/navigation/SearchBar';
import { RoutePanel } from './components/navigation/RoutePanel';
import { NavigationOverlay } from './components/navigation/NavigationOverlay';
import { LaneCard } from './components/lane/LaneCard';
import { Controls } from './components/ui/Controls';
import { SpeedPanel } from './components/ui/SpeedPanel';
import { useGeolocation } from './hooks/useGeolocation';
import { useOrientation } from './hooks/useOrientation';
import { useRoadMatching } from './hooks/useRoadMatching';
import { useRouting } from './hooks/useRouting';
import { useNavigation } from './hooks/useNavigation';
import { useMapRotation } from './hooks/useMapRotation';
import { loadRoads, hasRoads } from './services/roads';
import { bearing as calcBearing, distance as calcDistance } from './utils/geo';
import { distanceToRoute } from './utils/navigation';
import type { NavPoint } from './types/navigation';
import type { RoutePreference } from './types/routing';
import { rankRoutes } from './utils/routePreferences';
import { useT } from './i18n';

// "Locate" re-centers the map on the first GPS fix, then again only after
// the user has been stationary for this long (ms).
const LOCATE_IDLE_MS = 3000;
// Movement speed (m/s) above which the user is considered "moving" and the
// map is left alone while locating.
const LOCATE_MOVE_SPEED = 1.0;
// Auto re-route when the GPS position deviates this far (m) from the
// navigation route.
const OFF_ROUTE_THRESHOLD = 60;
// Minimum delay between automatic re-routes.
const REROUTE_COOLDOWN_MS = 10000;
// Consecutive off-route GPS checks (500 ms apart) required before re-routing,
// so a single glitchy fix does not trigger a re-route.
const REROUTE_CONSECUTIVE = 3;

function AppContent() {
  const { state: ctx, dispatch, setOrigin, setDestination, setRouteData, reroute } =
    useNavigationContext();

  const t = useT();

  const { position, error: gpsError, isActive: isGpsActive, start: startGps, stop: stopGps } =
    useGeolocation({ throttleMs: 500 });

  const orientation = useOrientation();
  const { match: roadMatch, currentRoad, direction, update: updateRoadMatch, snap: snapPosition } =
    useRoadMatching();
  const {
    loading: routingLoading,
    error: routingError,
    routes,
    calculateRoute,
    fetchRoutes,
    clear: clearRoutes,
  } = useRouting();
  const { startNavigation, stopNavigation, checkProgress } = useNavigation();
  const { mapRef, resetBearing } = useMapRotation();

  const [roadsLoaded, setRoadsLoaded] = useState(false);
  const [roadsError, setRoadsError] = useState<string | null>(null);
  const [selectedOrigin, setSelectedOrigin] = useState<NavPoint | null>(null);
  const [selectedDest, setSelectedDest] = useState<NavPoint | null>(null);
  const [mapClickMode, setMapClickMode] = useState<'origin' | 'dest' | null>(null);
  const [routePreference, setRoutePreference] = useState<RoutePreference>('balanced');
  const [monitorMode, setMonitorMode] = useState(false);
  const [showRoads, setShowRoads] = useState(true);
  const [isRerouting, setIsRerouting] = useState(false);

  // Load road data
  useEffect(() => {
    loadRoads(`${import.meta.env.BASE_URL}data/macau/roads.json`)
      .then(() => setRoadsLoaded(true))
      .catch((error) => {
        setRoadsError(error instanceof Error ? error.message : t('app.roadDataLoadError'));
        setRoadsLoaded(true);
      });
  }, [t]);

  // Update navigation context with GPS
  useEffect(() => {
    if (position) {
      dispatch({
        type: 'UPDATE_GPS',
        payload: { lat: position.lat, lng: position.lng, heading: position.heading },
      });
    }
  }, [position, dispatch]);

  // Update device heading
  useEffect(() => {
    dispatch({
      type: 'SET_DEVICE_HEADING',
      payload: orientation.smoothedHeading,
    });
  }, [orientation.smoothedHeading, dispatch]);

  // Fix the orientation offset with GPS heading when moving
  useEffect(() => {
    if (
      orientation.isEnabled &&
      orientation.smoothedHeading !== null &&
      position &&
      position.heading !== null &&
      position.heading >= 0
    ) {
      orientation.updateOffset?.(position.heading);
    }
  }, [position, orientation]);

  const isDrivingMode = ctx.state === 'navigating' || monitorMode;
  // Head-up camera follow is tied to driving/monitoring only. A plain
  // "locate" centers the map once (see below) instead of gluing the map to
  // every GPS fix, which would fight route-planning map clicks.
  const isHeadUpMode = isDrivingMode;

  // Mirror orientation.correctedHeading into a ref so the head-up camera
  // follow effect can read the latest heading without re-running on every
  // orientation event (which would stack easeTo animations and jitter the
  // camera on mobile).
  const correctedHeadingRef = React.useRef<number | null>(null);
  useEffect(() => {
    correctedHeadingRef.current = orientation.correctedHeading;
  }, [orientation.correctedHeading]);

  // Set when the user manually clears the origin so the auto-origin effect
  // below does not immediately re-fill it from GPS ("keep resetting my
  // origin" annoyance). Reset when a fresh planning session starts.
  const originClearedRef = React.useRef(false);
  // "Locate" centers the map on the GPS fix once per locate press, then
  // re-centers only after the user has been stationary for a while.
  const locateCenteredRef = React.useRef(false);
  const lastLocateMoveAtRef = React.useRef(0);
  // Auto re-route guards: in-flight fetch, cooldown, and sustained
  // off-route counter.
  const reroutingRef = React.useRef(false);
  const lastRerouteAtRef = React.useRef(0);
  const offRouteCountRef = React.useRef(0);

  // Position locked onto the current matched road when the match is close
  // enough, so GPS noise does not push the marker/camera to other places.
  const snappedPosition = React.useMemo(
    () => (position ? snapPosition(position.lat, position.lng) : null),
    [position, snapPosition]
  );

  // Follow and center the GPS in head-up mode while navigating or monitoring.
  const prevFollowRef = React.useRef<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    if (!position || !snappedPosition || !mapRef.current) return;
    const map = mapRef.current.getMap();

    if (isHeadUpMode) {
      let heading = 0;
      if (position.heading !== null && position.heading >= 0) {
        heading = position.heading;
      } else if (correctedHeadingRef.current !== null) {
        heading = correctedHeadingRef.current;
      } else if (prevFollowRef.current) {
        const prev = prevFollowRef.current;
        const moved = calcDistance(prev.lat, prev.lng, snappedPosition.lat, snappedPosition.lng);
        if (moved > 3) {
          heading = calcBearing(prev.lat, prev.lng, snappedPosition.lat, snappedPosition.lng);
        } else {
          heading = map.getBearing();
        }
      }

      map.easeTo({
        center: [snappedPosition.lng, snappedPosition.lat],
        bearing: heading,
        pitch: 0,
        duration: 300,
      });
      prevFollowRef.current = { lat: snappedPosition.lat, lng: snappedPosition.lng };
    }
  }, [position, snappedPosition, isHeadUpMode, mapRef]);

  // Reset camera rotation when leaving navigation mode.
  useEffect(() => {
    if (isHeadUpMode) return;
    prevFollowRef.current = null;
    const map = mapRef.current?.getMap();
    if (map && (map.getPitch() !== 0 || map.getBearing() !== 0)) {
      map.easeTo({ pitch: 0, bearing: 0, duration: 300 });
    }
  }, [isHeadUpMode, mapRef]);

  // Re-center the map on the GPS position: immediately on the first fix, and
  // again only after the user has been stationary for LOCATE_IDLE_MS. While
  // moving (or in driving/monitor mode) the map is left alone so the user
  // can pan/click freely.
  useEffect(() => {
    if (!isGpsActive || isDrivingMode || !position || !mapRef.current) return;

    const now = Date.now();
    const speed = position.speed;
    const isMoving = speed !== null && !isNaN(speed) && speed > LOCATE_MOVE_SPEED;
    if (isMoving) {
      lastLocateMoveAtRef.current = now;
      locateCenteredRef.current = false;
    }

    const idleLongEnough =
      lastLocateMoveAtRef.current === 0 ||
      now - lastLocateMoveAtRef.current >= LOCATE_IDLE_MS;
    if (idleLongEnough && !locateCenteredRef.current) {
      locateCenteredRef.current = true;
      mapRef.current.getMap().easeTo({
        center: [position.lng, position.lat],
        duration: 500,
      });
    }
  }, [isGpsActive, position, isDrivingMode, mapRef]);

  // Update road matching
  useEffect(() => {
    if (!position || !hasRoads()) return;
    updateRoadMatch(
      position.lat,
      position.lng,
      position.heading,
      orientation.correctedHeading
    );
  }, [position, orientation.correctedHeading, roadsLoaded, updateRoadMatch]);

  // Check navigation progress on each throttled GPS update.
  useEffect(() => {
    if (ctx.state === 'navigating' && position) checkProgress();
  }, [ctx.state, position, checkProgress]);

  // Auto re-route when the GPS position deviates from the navigation route:
  // a sustained off-route distance beyond the threshold triggers a fresh
  // route from the current position to the destination, ranked by the active
  // preference. Cooldown + consecutive-check guards prevent loops and
  // glitch-triggered re-routes.
  useEffect(() => {
    if (ctx.state !== 'navigating' || !position || !snappedPosition || !ctx.route || !ctx.destination) return;
    if (reroutingRef.current) return;

    // Use the road-locked position so ordinary GPS jitter (which the snap
    // absorbs) does not trigger false re-routes.
    const dist = distanceToRoute(snappedPosition.lat, snappedPosition.lng, ctx.route);
    if (dist > OFF_ROUTE_THRESHOLD) {
      offRouteCountRef.current += 1;
    } else {
      offRouteCountRef.current = 0;
    }

    const now = Date.now();
    if (
      offRouteCountRef.current >= REROUTE_CONSECUTIVE &&
      now - lastRerouteAtRef.current >= REROUTE_COOLDOWN_MS
    ) {
      reroutingRef.current = true;
      setIsRerouting(true);
      fetchRoutes(position.lng, position.lat, ctx.destination.lng, ctx.destination.lat)
        .then((newRoutes) => {
          if (newRoutes && newRoutes.length) {
            const ranked = rankRoutes(newRoutes, routePreference);
            if (ranked[0]) {
              reroute(ranked[0]);
              lastRerouteAtRef.current = Date.now();
              offRouteCountRef.current = 0;
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          reroutingRef.current = false;
          setIsRerouting(false);
        });
    }
  }, [ctx.state, position, snappedPosition, ctx.route, ctx.destination, routePreference, fetchRoutes, reroute]);

  const handleSearchSelect = useCallback(
    (lat: number, lng: number, name: string) => {
      const point: NavPoint = { lat, lng, name: name.split(',')[0] };
      // The selected place is the destination. If no origin exists yet, the
      // auto-origin effect snapshots the current GPS position as the origin
      // exactly once — it is never re-snapshotted on later destination picks.
      // Only when there is neither an origin nor a GPS fix do we fall back to
      // treating the first selection as the origin.
      if (selectedOrigin || position) {
        setSelectedDest(point);
        setDestination(point);
        return;
      }
      setSelectedOrigin(point);
      setOrigin(point);
    },
    [selectedOrigin, position, setOrigin, setDestination]
  );

  const handleMapClick = useCallback(
    (lng: number, lat: number) => {
      const point: NavPoint = {
        lat,
        lng,
        name: `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
      };
      if (mapClickMode === 'origin') {
        setSelectedOrigin(point);
        setOrigin(point);
        setMapClickMode(null);
      } else if (mapClickMode === 'dest') {
        // If no origin has been set yet, snapshot the current GPS position as
        // the origin once. (The auto-origin effect covers the case where the
        // GPS fix arrives only after this click.)
        if (!selectedOrigin && position) {
          const gpsOrigin: NavPoint = {
            lat: position.lat,
            lng: position.lng,
            name: t('app.currentLocation'),
          };
          setSelectedOrigin(gpsOrigin);
          setOrigin(gpsOrigin);
        }
        setSelectedDest(point);
        setDestination(point);
        setMapClickMode(null);
      }
    },
    [mapClickMode, selectedOrigin, position, setOrigin, setDestination, t]
  );

  const handlePointButtonClick = useCallback(
    (pointType: 'origin' | 'dest') => {
      if (mapClickMode !== pointType) {
        setMapClickMode(pointType);
        return;
      }

      setMapClickMode(null);
      clearRoutes();
      if (pointType === 'origin') {
        setSelectedOrigin(null);
        setOrigin(null);
        // Remember the manual clear so the auto-origin effect does not
        // immediately re-fill the origin from GPS.
        originClearedRef.current = true;
      } else {
        setSelectedDest(null);
        setDestination(null);
      }
    },
    [mapClickMode, clearRoutes, setOrigin, setDestination]
  );

  // Calculate route when both points are set
  useEffect(() => {
    if (selectedOrigin && selectedDest) {
      calculateRoute(
        selectedOrigin.lng,
        selectedOrigin.lat,
        selectedDest.lng,
        selectedDest.lat
      );
    }
  }, [selectedOrigin, selectedDest, calculateRoute]);

  // If a destination has been picked but no origin exists yet, use the
  // current GPS position as the origin. If there is no fix yet, start GPS so
  // one arrives (e.g. the user clicked the map without tapping "locate"
  // first). The origin is snapshotted once and never re-snapshotted, and the
  // ref guard prevents re-filling right after the user manually cleared it.
  useEffect(() => {
    if (!selectedDest || selectedOrigin || originClearedRef.current) return;
    if (!position) {
      if (!isGpsActive) startGps();
      return;
    }
    const gpsOrigin: NavPoint = {
      lat: position.lat,
      lng: position.lng,
      name: t('app.currentLocation'),
    };
    setSelectedOrigin(gpsOrigin);
    setOrigin(gpsOrigin);
  }, [position, selectedDest, selectedOrigin, isGpsActive, startGps, setOrigin, t]);

  const rankedRoutes = useMemo(
    () => rankRoutes(routes, routePreference),
    [routes, routePreference]
  );

  useEffect(() => {
    if (rankedRoutes[0] && ctx.state !== 'navigating') setRouteData(rankedRoutes[0]);
  }, [rankedRoutes, ctx.state, setRouteData]);

  const handlePreferenceChange = useCallback(
    (preference: RoutePreference) => {
      setRoutePreference(preference);
      const ranked = rankRoutes(routes, preference);
      if (ranked[0]) setRouteData(ranked[0]);
    },
    [routes, setRouteData]
  );

  const handleStartNavigation = useCallback(() => {
    startNavigation();
    if (!isGpsActive) startGps();
    void orientation.start();
  }, [startNavigation, isGpsActive, orientation, startGps]);

  const handleCancelRoute = useCallback(() => {
    setSelectedOrigin(null);
    setSelectedDest(null);
    setMapClickMode(null);
    originClearedRef.current = false;
    clearRoutes();
    stopNavigation();
    dispatch({ type: 'RESET' });
  }, [clearRoutes, dispatch, stopNavigation]);

  const handleLocate = useCallback(() => {
    if (isGpsActive) {
      setMonitorMode(false);
      stopGps();
    } else {
      // Tapping "locate" is a passive action — drop any active monitor mode
      // so we don't keep rendering the driving-style LaneCard while the user
      // is just checking their position.
      setMonitorMode(false);
      locateCenteredRef.current = false;
      lastLocateMoveAtRef.current = 0;
      startGps();
      void orientation.start();
    }
  }, [isGpsActive, orientation, startGps, stopGps]);

  const handleToggleMonitor = useCallback(() => {
    setMonitorMode((enabled) => {
      const next = !enabled;
      if (next) {
        if (!isGpsActive) startGps();
        void orientation.start();
      }
      return next;
    });
  }, [isGpsActive, orientation, startGps]);

  const handleToggleRoads = useCallback(() => {
    setShowRoads((v) => !v);
  }, []);

  const isLoading = !roadsLoaded || routingLoading;

  return (
    <div className="relative w-full h-full overflow-hidden">
      {/* Map */}
      <MapView onClick={handleMapClick} mapRef={mapRef} cursor={mapClickMode ? 'crosshair' : 'grab'}>
        <RoadLayer visible={roadsLoaded && showRoads && ctx.state !== 'navigating'} />
        <RouteLayer
          route={ctx.route}
          routes={ctx.state === 'ready' ? rankedRoutes : []}
          navigationState={ctx.state}
          currentStepIndex={ctx.currentStepIndex}
          gpsPosition={snappedPosition}
        />
        <CurrentRoadLayer road={currentRoad} direction={direction} />

        {/* Origin marker */}
        {selectedOrigin && (
          <Marker
            longitude={selectedOrigin.lng}
            latitude={selectedOrigin.lat}
            anchor="bottom"
            color="#1a73e8"
          />
        )}

        {/* Destination marker */}
        {selectedDest && (
          <Marker
            longitude={selectedDest.lng}
            latitude={selectedDest.lat}
            anchor="bottom"
            color="#ea4335"
          />
        )}

        {/* GPS marker - locked to the current road when a close match exists */}
        {position && snappedPosition && (
          <GPSMarker
            lat={snappedPosition.lat}
            lng={snappedPosition.lng}
            heading={position.heading}
          />
        )}
      </MapView>

      {/* Loading overlay */}
      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-white/50 z-20">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-3 border-blue-500 border-t-transparent rounded-full animate-spin" />
            <span className="text-sm text-gray-600">
              {routingLoading ? t('app.calculatingRoute') : t('app.loadingMapData')}
            </span>
          </div>
        </div>
      )}

      {/* Error messages */}
      {(gpsError || routingError || roadsError) && (
        <div className="absolute top-[calc(env(safe-area-inset-top)+4.75rem)] right-4 z-50 max-w-[calc(100%-2rem)]">
          <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-lg text-sm shadow-lg">
            {gpsError || routingError || roadsError}
          </div>
        </div>
      )}

      {/* Search bar - visible in idle/planning mode */}
      {!isDrivingMode && (
        <div className="absolute top-[calc(env(safe-area-inset-top)+1rem)] left-4 right-4 z-40 flex justify-center">
          <SearchBar onSelectLocation={handleSearchSelect} />
        </div>
      )}

      {/* LaneGo road editor - hidden */}
      {/* {!isDrivingMode && (
        <a
          href={`${import.meta.env.BASE_URL}editor.html`}
          className="absolute top-20 right-4 z-20 hidden rounded-lg bg-white/90 px-3 py-2 text-sm font-medium text-blue-700 shadow-md transition-colors hover:bg-white lg:block"
          title={t('app.editorTooltip')}
        >
          {t('app.editorLink')}
        </a>
      )} */}

      {/* Route panel - visible when route is ready */}
      {ctx.state === 'ready' && ctx.route && (
        <div className="absolute bottom-[calc(env(safe-area-inset-bottom)+1rem)] left-1/2 -translate-x-1/2 z-30">
          <RoutePanel
            route={ctx.route}
            routes={rankedRoutes.length ? rankedRoutes : [ctx.route]}
            onSelectRoute={setRouteData}
            onStartNavigation={handleStartNavigation}
            onCancel={handleCancelRoute}
            preference={routePreference}
            onPreferenceChange={handlePreferenceChange}
          />
        </div>
      )}

      {/* Navigation overlay */}
      <NavigationOverlay />

      {/* Auto re-route indicator */}
      {isRerouting && (
        <div className="absolute top-[calc(env(safe-area-inset-top)+5.5rem)] left-1/2 -translate-x-1/2 z-40">
          <div className="bg-blue-600 text-white px-4 py-2 rounded-full text-sm font-medium shadow-lg whitespace-nowrap">
            {t('nav.rerouting')}
          </div>
        </div>
      )}

      {/* Lane card - visible when navigating and on a road */}
      {isDrivingMode && (
        <div className={`absolute left-1/2 -translate-x-1/2 z-30 w-full flex justify-center pointer-events-none ${ctx.state === 'navigating' ? 'bottom-[calc(env(safe-area-inset-bottom)+4.25rem)]' : 'bottom-[calc(env(safe-area-inset-bottom)+1rem)]'}`}>
          <LaneCard
            road={currentRoad}
            direction={direction}
            compact
            matchDistance={roadMatch?.distance}
          />
        </div>
      )}

      {/* Controls */}
      {ctx.state !== 'navigating' && ctx.state !== 'ready' && (
        <Controls
          onLocate={handleLocate}
          isLocating={isGpsActive}
          orientationEnabled={orientation.isEnabled}
          onToggleOrientation={orientation.toggle}
          deviceHeading={orientation.smoothedHeading}
          onResetBearing={resetBearing}
          monitorMode={monitorMode}
          onToggleMonitor={handleToggleMonitor}
          showRoads={showRoads}
          onToggleRoads={handleToggleRoads}
        />
      )}

      {/* Speed panel - visible while GPS is active, but hidden while the
          route is ready (RoutePanel occupies the bottom and the speed pill
          would cover its confirm button) and while navigating (the
          trip-summary pill sits at the bottom). */}
      {isGpsActive && position && ctx.state !== 'navigating' && ctx.state !== 'ready' && (
        <div
          className={`absolute z-40 ${isDrivingMode ? 'top-[calc(env(safe-area-inset-top)+1rem)] left-1/2 -translate-x-1/2' : 'left-4 bottom-[calc(env(safe-area-inset-bottom)+1rem)]'}`}
        >
          <SpeedPanel
            speed={position.speed}
            heading={position.heading}
            accuracy={position.accuracy}
            showHeading={!isDrivingMode}
            roadName={isDrivingMode ? currentRoad?.name : undefined}
            direction={direction}
            compact={isDrivingMode}
          />
        </div>
      )}

      {/* Route planning mode indicator */}
      {mapClickMode && !isDrivingMode && (
        <div className="absolute top-36 sm:top-32 left-1/2 -translate-x-1/2 z-20">
          <div className="bg-blue-600 text-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium shadow-lg whitespace-nowrap">
            {mapClickMode === 'origin'
              ? t('app.clickSetOrigin')
              : t('app.clickSetDest')}
          </div>
        </div>
      )}

      {/* Point selection buttons */}
      {!isDrivingMode && ctx.state !== 'arrived' && (
        <div className="absolute top-24 sm:top-20 left-1/2 -translate-x-1/2 z-10 flex gap-2">
          <button
            onClick={() => handlePointButtonClick('origin')}
            aria-pressed={mapClickMode === 'origin'}
            className={`min-w-[7.5rem] px-5 py-2 rounded-full text-sm font-medium whitespace-nowrap shadow-md transition-colors ${
              mapClickMode === 'origin'
                ? 'bg-blue-600 text-white'
                : selectedOrigin
                  ? 'bg-green-600 text-white hover:bg-green-700'
                : 'bg-white text-gray-700 hover:bg-gray-100'
            }`}
          >
            {t('app.setOrigin')}
          </button>
          <button
            onClick={() => handlePointButtonClick('dest')}
            aria-pressed={mapClickMode === 'dest'}
            className={`min-w-[7.5rem] px-5 py-2 rounded-full text-sm font-medium whitespace-nowrap shadow-md transition-colors ${
              mapClickMode === 'dest'
                ? 'bg-blue-600 text-white'
                : selectedDest
                  ? 'bg-green-600 text-white hover:bg-green-700'
                : 'bg-white text-gray-700 hover:bg-gray-100'
            }`}
          >
            {t('app.setDest')}
          </button>
        </div>
      )}

      {/* Arrived notification */}
      {ctx.state === 'arrived' && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-2xl shadow-2xl p-8 text-center max-w-sm mx-4">
            <div className="text-5xl mb-4">🎉</div>
            <h2 className="text-2xl font-bold text-gray-800 mb-2">{t('app.arrived')}</h2>
            <p className="text-gray-500 mb-6">{ctx.destination?.name}</p>
            <button
              onClick={handleCancelRoute}
              className="bg-blue-600 hover:bg-blue-700 text-white font-medium px-6 py-2.5 rounded-lg transition-colors"
            >
              {t('app.endNav')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function App() {
  return (
    <NavigationProvider>
      <AppContent />
    </NavigationProvider>
  );
}

export default App;
