import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import { ensureLocationPermission, hasLocationPermission } from '../locationPermission';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { MapLibreView } from '../components';
import {
  analyzeRouteSignal,
  buildNetworkZones,
  computeDeadzoneDetour,
  DEFAULT_CENTER,
  fetchWalkingRoute,
  formatCoordLabel,
  formatDistance,
  formatDuration,
  searchPlaces,
  SIGNAL_META,
} from '../mapUtils';
import { colors } from '../theme/colors';

function signalFromNetInfo(network) {
  if (!network) return null;
  if (network.isConnected === false) return 'no_signal';
  const strength = network?.details?.strength;
  if (Number.isFinite(strength) && strength >= 0) {
    if (strength < 30) return 'weak';
    if (strength < 65) return 'fair';
    return 'good';
  }
  return network.isConnected ? 'good' : null;
}

export function MapsScreen() {
  const [userLocation, setUserLocation] = useState(null);
  const [userSignal, setUserSignal] = useState(null);
  const [locationDenied, setLocationDenied] = useState(false);
  const [locationGranted, setLocationGranted] = useState(false);

  const [startPoint, setStartPoint] = useState(null);
  const [destinationPoint, setDestinationPoint] = useState(null);
  const [startQuery, setStartQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [activeField, setActiveField] = useState(null); // 'start' | 'dest' | null
  const [pickMode, setPickMode] = useState(null); // 'start' | 'dest' | null

  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(null);

  const [avoidDeadzones, setAvoidDeadzones] = useState(true);
  const [routeData, setRouteData] = useState(null);
  const [routing, setRouting] = useState(false);

  const [followSelf, setFollowSelf] = useState(true);
  const [showSignalLayer, setShowSignalLayer] = useState(true);
  const [mapStyle, setMapStyle] = useState('positron');
  const [statusNotice, setStatusNotice] = useState(null);

  // The search panel's position: 0 is full screen, 1 is down at the resting panel.
  const searchSheetPosition = useRef(new Animated.Value(0)).current;
  const [openedByDrag, setOpenedByDrag] = useState(false);
  const rootHeightRef = useRef(0);
  const restingHeightRef = useRef(0);
  const dragStartRef = useRef(0);
  // How far the top of the panel moves between those two positions.
  const searchSheetTravel = () => Math.max(0, rootHeightRef.current - restingHeightRef.current);

  const expandSearch = useCallback(() => {
    Animated.spring(searchSheetPosition, {
      toValue: 0,
      bounciness: 0,
      useNativeDriver: false, // Layout properties cannot use the native driver.
    }).start();
  }, [searchSheetPosition]);

  // Slides the panel down, then swaps in the resting view.
  const collapseSearch = useCallback(() => {
    Keyboard.dismiss();
    Animated.timing(searchSheetPosition, {
      toValue: 1,
      duration: 200,
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished) setActiveField(null); // Not finished means a new drag caught the panel.
    });
  }, [searchSheetPosition]);

  const searchSheetPan = useRef(null);
  if (!searchSheetPan.current) {
    const positionAfter = (dy) => {
      const travel = searchSheetTravel();
      if (!travel) return dragStartRef.current;
      return Math.min(1, Math.max(0, dragStartRef.current + dy / travel));
    };
    const settle = (_, gesture) => {
      // A flick decides by direction, a slow drag by how far down the panel is.
      const flicked = Math.abs(gesture.vy) > 0.5;
      if (flicked ? gesture.vy > 0 : positionAfter(gesture.dy) > 0.3) collapseSearch();
      else expandSearch();
    };
    searchSheetPan.current = PanResponder.create({
      // Only claim vertical drags, so taps still reach the inputs and buttons.
      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        searchSheetPosition.stopAnimation((value) => {
          dragStartRef.current = value;
        });
      },
      onPanResponderMove: (_, gesture) => {
        searchSheetPosition.setValue(positionAfter(gesture.dy));
      },
      onPanResponderRelease: settle,
      onPanResponderTerminate: settle,
    });
  }

  // Dragging up on the resting panel opens the search. The ref keeps the responder, which is
  // created once, calling the latest function.
  const openSearchRef = useRef(null);
  const restingSheetPan = useRef(null);
  if (!restingSheetPan.current) {
    restingSheetPan.current = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        gesture.dy < -6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy < -30 || gesture.vy < -0.5) openSearchRef.current();
      },
    });
  }

  // The next search starts full screen again.
  useEffect(() => {
    if (activeField) return;
    searchSheetPosition.setValue(0);
    setOpenedByDrag(false);
  }, [activeField, searchSheetPosition]);

  const cameraCounter = useRef(0);
  const [cameraRequest, setCameraRequest] = useState(null);

  const requestCamera = useCallback((cam) => {
    cameraCounter.current += 1;
    setCameraRequest({ id: cameraCounter.current, ...cam });
  }, []);

  // Opening the screen never asks. It only notices a permission that is already granted.
  useEffect(() => {
    let active = true;
    hasLocationPermission().then((granted) => {
      if (active && granted) setLocationGranted(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!locationGranted) return undefined;
    let active = true;
    let watcher;

    async function initLocation() {
      try {
        setLocationDenied(false);

        const lastKnown = await Location.getLastKnownPositionAsync().catch(() => null);
        if (active && lastKnown?.coords) {
          const fix = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
            accuracy: lastKnown.coords.accuracy ?? 25,
          };
          setUserLocation(fix);
          setStartPoint((prev) =>
            prev ?? { ...fix, label: 'My location', isCurrentLocation: true }
          );
          setStartQuery((prev) => prev || 'My location');
          setStatusNotice(null);
        }

        const current = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        }).catch(() => null);
        if (active && current?.coords) {
          const fix = {
            latitude: current.coords.latitude,
            longitude: current.coords.longitude,
            accuracy: current.coords.accuracy ?? 25,
          };
          setUserLocation(fix);
          setStartPoint((prev) =>
            prev ?? { ...fix, label: 'My location', isCurrentLocation: true }
          );
          setStartQuery((prev) => prev || 'My location');
          setStatusNotice(null);
        }

        watcher = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.High,
            timeInterval: 5000,
            distanceInterval: 15,
          },
          ({ coords }) => {
            if (!active) return;
            const fix = {
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: coords.accuracy ?? 25,
            };
            setUserLocation(fix);
            setStartPoint((prev) =>
              prev?.isCurrentLocation
                ? { ...fix, label: 'My location', isCurrentLocation: true }
                : prev
            );
            setStatusNotice(null);
          }
        );
      } catch {
        if (active) setLocationDenied(true);
      }
    }

    initLocation();

    return () => {
      active = false;
      watcher?.remove();
    };
  }, [locationGranted]);

  useEffect(() => {
    let active = true;
    NetInfo.fetch()
      .then((net) => {
        if (active) setUserSignal(signalFromNetInfo(net));
      })
      .catch(() => {});
    const unsubscribeNet = NetInfo.addEventListener((net) => {
      if (active) setUserSignal(signalFromNetInfo(net));
    });
    return () => {
      active = false;
      unsubscribeNet();
    };
  }, []);

  useEffect(() => {
    if (followSelf && userLocation) {
      requestCamera({
        latitude: userLocation.latitude,
        longitude: userLocation.longitude,
        zoom: 15,
      });
    }
  }, [followSelf, userLocation, requestCamera]);

  const zonesRef = useRef([]);
  const zoneAnchorRef = useRef(null);

  const anchorCenter = useMemo(() => {
    const candidate = startPoint ?? userLocation ?? DEFAULT_CENTER;
    const prev = zoneAnchorRef.current;
    if (
      !prev ||
      Math.abs(candidate.latitude - prev.latitude) > 0.01 ||
      Math.abs(candidate.longitude - prev.longitude) > 0.01
    ) {
      zoneAnchorRef.current = candidate;
    }
    return zoneAnchorRef.current;
  }, [startPoint, userLocation]);

  const zones = useMemo(() => {
    const built = buildNetworkZones(anchorCenter, [], null, null);
    zonesRef.current = built;
    return built;
  }, [anchorCenter]);

  useEffect(() => {
    if (!activeField) {
      setSearchResults([]);
      setSearchError(null);
      return;
    }
    const query = activeField === 'start' ? startQuery : destQuery;
    if (!query || query.trim().length < 2 || query === 'My location') {
      setSearchResults([]);
      setSearchError(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const results = await searchPlaces(query, anchorCenter);
        if (!cancelled) setSearchResults(results);
      } catch {
        if (!cancelled) {
          setSearchResults([]);
          setSearchError('Search unavailable offline. Use "Pick on map".');
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeField, startQuery, destQuery, anchorCenter]);

  useEffect(() => {
    if (!startPoint || !destinationPoint) {
      setRouteData(null);
      return;
    }

    let cancelled = false;
    async function computeRoute() {
      setRouting(true);
      const detour = avoidDeadzones
        ? computeDeadzoneDetour(startPoint, destinationPoint, zones)
        : null;
      const waypoints = detour
        ? [startPoint, detour, destinationPoint]
        : [startPoint, destinationPoint];

      const fetched = await fetchWalkingRoute(waypoints);
      if (cancelled || !fetched) return;

      const analysis = analyzeRouteSignal(fetched.coordinates, zones);
      setRouteData({ ...fetched, analysis });
      setRouting(false);

      setFollowSelf(false);
      requestCamera({
        bounds: [startPoint, destinationPoint],
      });
    }

    computeRoute();
    return () => {
      cancelled = true;
    };
  }, [
    startPoint?.latitude,
    startPoint?.longitude,
    destinationPoint?.latitude,
    destinationPoint?.longitude,
    avoidDeadzones,
    zones,
    requestCamera,
  ]);

  // Opens the search full screen without the keyboard. Tapping a field brings that up.
  function openSearchFullScreen() {
    setOpenedByDrag(true);
    searchSheetPosition.setValue(1); // Start at the resting height so the panel slides up.
    setActiveField(startPoint ? 'dest' : 'start');
    expandSearch();
  }
  openSearchRef.current = openSearchFullScreen;

  function applyPoint(field, point) {
    if (field === 'start') {
      setStartPoint(point);
      setStartQuery(point.label);
    } else {
      setDestinationPoint(point);
      setDestQuery(point.label);
    }
    setActiveField(null);
    setPickMode(null);
    setSearchResults([]);
    Keyboard.dismiss();
  }

  // Asks for location if it is not allowed yet. A yes also starts the tracking effect above.
  async function requestLocation() {
    const granted = await ensureLocationPermission();
    setLocationGranted(granted);
    setLocationDenied(!granted);
    return granted;
  }

  async function handleUseCurrentLocation(field) {
    let here = userLocation;
    if (!here) {
      if (!locationGranted && !(await requestLocation())) return;
      const pos =
        (await Location.getLastKnownPositionAsync().catch(() => null)) ||
        (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null));
      here = pos?.coords;
    }
    if (!here) {
      setStatusNotice('GPS is not ready yet. Use "Pick on map" or search.');
      return;
    }
    applyPoint(field, {
      latitude: here.latitude,
      longitude: here.longitude,
      label: 'My location',
      isCurrentLocation: true,
    });
  }

  function handleSwapPoints() {
    const prevStart = startPoint;
    const prevDest = destinationPoint;
    setStartPoint(prevDest);
    setDestinationPoint(prevStart);
    setStartQuery(prevDest?.label ?? '');
    setDestQuery(prevStart?.label ?? '');
  }

  function handleClearRoute() {
    setDestinationPoint(null);
    setDestQuery('');
    setRouteData(null);
    setActiveField(null);
    setPickMode(null);
  }

  function handleMapTap(coord) {
    if (!pickMode) return;
    applyPoint(pickMode, {
      latitude: coord.latitude,
      longitude: coord.longitude,
      label: `Pinned (${formatCoordLabel(coord)})`,
    });
  }

  async function handleCenterOnMe() {
    setStatusNotice(userLocation ? null : 'Checking GPS...');
    try {
      if (!(await requestLocation())) {
        setStatusNotice(null);
        return;
      }
      const pos =
        (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(
          () => null
        )) ||
        (await Location.getLastKnownPositionAsync().catch(() => null));
      if (pos?.coords) {
        const fix = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy ?? 25,
        };
        setUserLocation(fix);
        setStartPoint((prev) =>
          prev?.isCurrentLocation
            ? { ...fix, label: 'My location', isCurrentLocation: true }
            : prev
        );
        setFollowSelf(true);
        setStatusNotice(null);
        requestCamera({ latitude: fix.latitude, longitude: fix.longitude, zoom: 15 });
      } else {
        setStatusNotice('No GPS fix yet. Set a location in emulator Extended Controls.');
      }
    } catch {
      setStatusNotice('Unable to read GPS location.');
    }
  }

  const quickWaypoints = useMemo(() => {
    if (!activeField) return [];
    const base = userLocation ?? DEFAULT_CENTER;
    return [
      {
        id: 'quick-trailhead',
        label: 'Trailhead Hub',
        detail: 'Start point near map center',
        latitude: base.latitude,
        longitude: base.longitude,
      },
      {
        id: 'quick-ridge',
        label: 'North Ridge Lookout',
        detail: 'Route across coverage zones',
        latitude: base.latitude + 0.0095,
        longitude: base.longitude + 0.0072,
      },
    ];
  }, [activeField, userLocation]);

  const routeSignalBanner = useMemo(() => {
    if (!routeData) return null;
    const { status, deadzoneHits, weakHits, breakdown } = routeData.analysis;
    if (status === 'deadzone') {
      return {
        tone: 'danger',
        title: `Crosses ${deadzoneHits.length} demo deadzone${deadzoneHits.length > 1 ? 's' : ''}`,
      };
    }
    if (status === 'weak') {
      return {
        tone: 'warn',
        title: `Crosses ${weakHits.length} demo weak-signal area${weakHits.length > 1 ? 's' : ''}`,
      };
    }
    if (status === 'unknown') {
      return { title: breakdown.unknown === 1 ? 'Coverage unknown' : 'Coverage unknown along part of route' };
    }
    return { tone: 'ok', title: breakdown.fair ? 'Fair signal in demo coverage' : 'Good signal in demo coverage' };
  }, [routeData]);

  return (
    <View
      style={styles.root}
      onLayout={(event) => {
        rootHeightRef.current = event.nativeEvent.layout.height;
      }}
    >
      <View style={styles.mapStage}>
        <MapLibreView
          initialCenter={anchorCenter}
          mapStyle={mapStyle}
          showSignalLayer={showSignalLayer}
          zones={zones}
          routeSegments={routeData?.analysis?.segments ?? []}
          startPoint={startPoint}
          destinationPoint={destinationPoint}
          userLocation={userLocation}
          cameraRequest={cameraRequest}
          onMapTap={handleMapTap}
          onUserPan={() => setFollowSelf(false)}
        />

        <View style={styles.topLeftOverlay} pointerEvents="box-none">
          {showSignalLayer ? (
            <View style={styles.topSignalBar}>
              <View style={styles.gradientTrack}>
                <View style={[styles.gradientStop, { backgroundColor: SIGNAL_META.no_signal.color }]} />
                <View style={[styles.gradientStop, { backgroundColor: SIGNAL_META.weak.color }]} />
                <View style={[styles.gradientStop, { backgroundColor: SIGNAL_META.fair.color }]} />
                <View style={[styles.gradientStop, { backgroundColor: SIGNAL_META.good.color }]} />
              </View>
              <View style={styles.gradientLabels}>
                <Text style={styles.gradientLabelText}>Deadzone</Text>
                <Text style={styles.gradientLabelText}>Weak</Text>
                <Text style={styles.gradientLabelText}>Good</Text>
              </View>
            </View>
          ) : null}

          {pickMode ? (
            <View style={styles.pickBanner}>
              <Text style={styles.pickBannerText}>
                Tap map to set {pickMode === 'start' ? 'Start' : 'Destination'}
              </Text>
              <Pressable
                onPress={() => setPickMode(null)}
                accessibilityRole="button"
                style={styles.pickCancelBtn}
              >
                <Text style={styles.pickCancelText}>Cancel</Text>
              </Pressable>
            </View>
          ) : null}

          {locationDenied ? (
            <View style={styles.noticeBanner}>
              <Text style={styles.noticeText}>
                Location off. Use "Pick on map" or search below.
              </Text>
            </View>
          ) : statusNotice ? (
            <View style={styles.noticeBanner}>
              <Text style={styles.noticeText}>{statusNotice}</Text>
              <Pressable
                onPress={() => setStatusNotice(null)}
                accessibilityRole="button"
                accessibilityLabel="Dismiss notice"
                style={styles.inlineIconBtn}
              >
                <MaterialIcons name="close" size={18} color={colors.textPrimary} />
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={styles.topRightPill}>
          <Pressable
            onPress={() =>
              setMapStyle((s) =>
                s === 'positron' ? 'liberty' : s === 'liberty' ? 'fiord' : 'positron'
              )
            }
            accessibilityRole="button"
            accessibilityLabel={`Switch map style (current: ${mapStyle})`}
            style={({ pressed }) => [styles.pillHalfTop, pressed && styles.pressed]}
          >
            <MaterialIcons name="layers" size={21} color={colors.textPrimary} />
          </Pressable>
          <View style={styles.pillDivider} />
          <Pressable
            onPress={() => setShowSignalLayer((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={showSignalLayer ? 'Hide cellular signal overlay' : 'Show cellular signal overlay'}
            style={({ pressed }) => [
              styles.pillHalfBottom,
              showSignalLayer && styles.pillHalfActive,
              pressed && styles.pressed,
            ]}
          >
            <MaterialIcons
              name="cell-tower"
              size={21}
              color={showSignalLayer ? colors.surface : colors.textPrimary}
            />
          </Pressable>
        </View>

        <Pressable
          onPress={handleCenterOnMe}
          accessibilityRole="button"
          accessibilityLabel="Center on my location"
          style={({ pressed }) => [
            styles.bottomLeftLocationBtn,
            followSelf && styles.locationBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <MaterialIcons
            name="near-me"
            size={21}
            color={followSelf ? colors.surface : colors.textPrimary}
          />
        </Pressable>
      </View>

      <Animated.View
        {...(activeField ? {} : restingSheetPan.current.panHandlers)}
        onLayout={(event) => {
          if (!activeField) restingHeightRef.current = event.nativeEvent.layout.height;
        }}
        style={[
          styles.bottomSheet,
          activeField && styles.bottomSheetSearching,
          activeField && {
            top: searchSheetPosition.interpolate({
              inputRange: [0, 1],
              outputRange: [0, searchSheetTravel()],
              extrapolate: 'clamp',
            }),
            borderTopLeftRadius: searchSheetPosition.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 24],
              extrapolate: 'clamp',
            }),
            borderTopRightRadius: searchSheetPosition.interpolate({
              inputRange: [0, 1],
              outputRange: [0, 24],
              extrapolate: 'clamp',
            }),
          },
        ]}
      >
        {!activeField ? (
          <Pressable
            onPress={openSearchFullScreen}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Expand search to full screen"
          >
            <View style={styles.sheetHandle} />
          </Pressable>
        ) : null}

        {activeField ? (
          <>
            <View {...searchSheetPan.current.panHandlers}>
              <Pressable
                onPress={collapseSearch}
                accessibilityRole="button"
                accessibilityLabel="Close search"
                style={styles.dragHandleArea}
              >
                <View style={styles.sheetHandle} />
              </Pressable>
              <View style={styles.routeInputsCard}>
                <View style={styles.inputsColumn}>
                  <View style={styles.inputRow}>
                    <View style={[styles.pointDot, { backgroundColor: colors.ok }]} />
                    <TextInput
                      value={startQuery}
                      onChangeText={(text) => {
                        setStartQuery(text);
                        setActiveField('start');
                      }}
                      onFocus={() => setActiveField('start')}
                      placeholder="Starting point"
                      placeholderTextColor={colors.textSecondary}
                      style={styles.input}
                      accessibilityLabel="Starting point"
                      returnKeyType="search"
                      autoFocus={!openedByDrag && activeField === 'start'}
                    />
                    {startQuery ? (
                      <Pressable
                        onPress={() => {
                          setStartPoint(null);
                          setStartQuery('');
                          setActiveField('start');
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Clear starting point"
                        style={styles.inlineIconBtn}
                      >
                        <MaterialIcons name="close" size={18} color={colors.textSecondary} />
                      </Pressable>
                    ) : null}
                  </View>

                  <View style={styles.inputDivider} />

                  <View style={styles.inputRow}>
                    <View style={[styles.pointDot, { backgroundColor: colors.warn }]} />
                    <TextInput
                      value={destQuery}
                      onChangeText={(text) => {
                        setDestQuery(text);
                        setActiveField('dest');
                      }}
                      onFocus={() => setActiveField('dest')}
                      placeholder="Destination"
                      placeholderTextColor={colors.textSecondary}
                      style={styles.input}
                      accessibilityLabel="Destination"
                      returnKeyType="search"
                      autoFocus={!openedByDrag && activeField === 'dest'}
                    />
                    {destQuery ? (
                      <Pressable
                        onPress={handleClearRoute}
                        accessibilityRole="button"
                        accessibilityLabel="Clear destination"
                        style={styles.inlineIconBtn}
                      >
                        <MaterialIcons name="close" size={18} color={colors.textSecondary} />
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <Pressable
                  onPress={handleSwapPoints}
                  accessibilityRole="button"
                  accessibilityLabel="Swap starting point and destination"
                  style={({ pressed }) => [styles.swapBtn, pressed && styles.pressed]}
                >
                  <MaterialIcons name="swap-vert" size={22} color={colors.textPrimary} />
                </Pressable>
              </View>
            </View>

            <View style={styles.suggestionsWrap}>
              <View style={styles.quickActionRow}>
                <Pressable
                  onPress={() => handleUseCurrentLocation(activeField)}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.quickChip, pressed && styles.pressed]}
                >
                  <MaterialIcons name="my-location" size={16} color={colors.primary} />
                  <Text style={styles.quickChipText}>Use my GPS</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setPickMode(activeField);
                    setActiveField(null);
                    Keyboard.dismiss();
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.quickChip, pressed && styles.pressed]}
                >
                  <MaterialIcons name="place" size={16} color={colors.primary} />
                  <Text style={styles.quickChipText}>Pick on map</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setActiveField(null);
                    Keyboard.dismiss();
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Close search"
                  style={styles.dismissSearchBtn}
                >
                  <MaterialIcons name="expand-more" size={22} color={colors.textSecondary} />
                </Pressable>
              </View>

              {searching ? (
                <View style={styles.searchStatusRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.searchStatusText}>Searching places...</Text>
                </View>
              ) : null}

              {searchError ? <Text style={styles.searchErrorText}>{searchError}</Text> : null}

              <ScrollView style={styles.suggestionsList} keyboardShouldPersistTaps="handled">
                {searchResults.map((place) => (
                  <Pressable
                    key={place.id}
                    onPress={() =>
                      applyPoint(activeField, {
                        latitude: place.latitude,
                        longitude: place.longitude,
                        label: place.label,
                      })
                    }
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.suggestionItem, pressed && styles.pressed]}
                  >
                    <MaterialIcons name="location-on" size={19} color={colors.textSecondary} />
                    <View style={styles.suggestionTextCol}>
                      <Text style={styles.suggestionTitle} numberOfLines={1}>
                        {place.label}
                      </Text>
                      {place.detail ? (
                        <Text style={styles.suggestionDetail} numberOfLines={1}>
                          {place.detail}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))}

                {searchResults.length === 0 && !searching
                  ? quickWaypoints.map((wp) => (
                      <Pressable
                        key={wp.id}
                        onPress={() =>
                          applyPoint(activeField, {
                            latitude: wp.latitude,
                            longitude: wp.longitude,
                            label: wp.label,
                          })
                        }
                        accessibilityRole="button"
                        style={({ pressed }) => [styles.suggestionItem, pressed && styles.pressed]}
                      >
                        <MaterialIcons name="terrain" size={19} color={colors.primary} />
                        <View style={styles.suggestionTextCol}>
                          <Text style={styles.suggestionTitle}>{wp.label}</Text>
                          <Text style={styles.suggestionDetail}>{wp.detail}</Text>
                        </View>
                      </Pressable>
                    ))
                  : null}
              </ScrollView>
            </View>
          </>
        ) : (
          <View style={styles.routeInputsCard}>
            <View style={styles.inputsColumn}>
              <View style={styles.inputRow}>
                <View style={[styles.pointDot, { backgroundColor: colors.ok }]} />
                <TextInput
                  value={startQuery}
                  onChangeText={(text) => {
                    setStartQuery(text);
                    setActiveField('start');
                  }}
                  onFocus={() => setActiveField('start')}
                  placeholder="Starting point"
                  placeholderTextColor={colors.textSecondary}
                  style={styles.input}
                  accessibilityLabel="Starting point"
                  returnKeyType="search"
                />
                {startQuery ? (
                  <Pressable
                    onPress={() => {
                      setStartPoint(null);
                      setStartQuery('');
                      setActiveField('start');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear starting point"
                    style={styles.inlineIconBtn}
                  >
                    <MaterialIcons name="close" size={18} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.inputDivider} />

              <View style={styles.inputRow}>
                <View style={[styles.pointDot, { backgroundColor: colors.warn }]} />
                <TextInput
                  value={destQuery}
                  onChangeText={(text) => {
                    setDestQuery(text);
                    setActiveField('dest');
                  }}
                  onFocus={() => setActiveField('dest')}
                  placeholder="Destination"
                  placeholderTextColor={colors.textSecondary}
                  style={styles.input}
                  accessibilityLabel="Destination"
                  returnKeyType="search"
                />
                {destQuery ? (
                  <Pressable
                    onPress={handleClearRoute}
                    accessibilityRole="button"
                    accessibilityLabel="Clear destination"
                    style={styles.inlineIconBtn}
                  >
                    <MaterialIcons name="close" size={18} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            <Pressable
              onPress={handleSwapPoints}
              accessibilityRole="button"
              accessibilityLabel="Swap starting point and destination"
              style={({ pressed }) => [styles.swapBtn, pressed && styles.pressed]}
            >
              <MaterialIcons name="swap-vert" size={22} color={colors.textPrimary} />
            </Pressable>
          </View>
        )}

        {routeData && routeSignalBanner ? (
          <View style={styles.routeSummary}>
            <View style={styles.routeSummaryHeader}>
              <View style={styles.routeTitleCol}>
                <Text style={styles.routeTitle}>
                  {formatDuration(routeData.durationSeconds)} · {formatDistance(routeData.distanceMeters)}
                  {routeData.isFallback ? ' (Direct)' : ''}
                </Text>
                <Text
                  style={[
                    styles.routeSubtitle,
                    routeSignalBanner.tone === 'danger' && { color: colors.danger },
                    routeSignalBanner.tone === 'warn' && { color: colors.warn },
                    routeSignalBanner.tone === 'ok' && { color: colors.ok },
                  ]}
                >
                  {routeSignalBanner.title}
                </Text>
              </View>
              {routing ? <ActivityIndicator size="small" color={colors.primary} /> : null}
              <Pressable
                onPress={() => setAvoidDeadzones((v) => !v)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  avoidDeadzones ? styles.avoidBtnActive : styles.avoidBtn,
                  pressed && styles.pressed,
                ]}
              >
                <MaterialIcons
                  name="shield"
                  size={16}
                  color={avoidDeadzones ? colors.surface : colors.textPrimary}
                />
                <Text style={avoidDeadzones ? styles.avoidBtnActiveText : styles.avoidBtnText}>
                  {avoidDeadzones ? 'Avoiding' : 'Avoid'}
                </Text>
              </Pressable>
            </View>

            {routeData.analysis?.breakdown ? (
              <View style={styles.signalBarTrack}>
                {(['good', 'fair', 'weak', 'no_signal', 'unknown']).map((key) => {
                  const ratio = routeData.analysis.breakdown[key] ?? 0;
                  if (ratio <= 0.01) return null;
                  return (
                    <View
                      key={key}
                      style={[
                        styles.signalBarFill,
                        { flex: ratio, backgroundColor: SIGNAL_META[key].color },
                      ]}
                    />
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  mapStage: {
    flex: 1,
    position: 'relative',
  },
  topLeftOverlay: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 72,
    gap: 8,
  },
  topSignalBar: {
    backgroundColor: 'rgba(15, 21, 17, 0.90)',
    borderColor: colors.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  gradientTrack: {
    flexDirection: 'row',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  gradientStop: {
    flex: 1,
  },
  gradientLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  gradientLabelText: {
    color: colors.textPrimary,
    fontSize: 11,
    fontWeight: '600',
  },
  topRightPill: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(15, 21, 17, 0.92)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    overflow: 'hidden',
  },
  pillHalfTop: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: 8,
  },
  pillHalfBottom: {
    width: 46,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillHalfActive: {
    backgroundColor: colors.primary,
  },
  bottomLeftLocationBtn: {
    position: 'absolute',
    left: 14,
    bottom: 34,
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(15, 21, 17, 0.92)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locationBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  pickBanner: {
    backgroundColor: 'rgba(15, 21, 17, 0.94)',
    borderColor: colors.primary,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pickBannerText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '500',
  },
  pickCancelBtn: {
    minHeight: 36,
    paddingHorizontal: 10,
    justifyContent: 'center',
    backgroundColor: colors.containerHi,
    borderRadius: 8,
  },
  pickCancelText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  noticeBanner: {
    backgroundColor: 'rgba(15, 21, 17, 0.94)',
    borderColor: colors.warn,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  noticeText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  bottomSheet: {
    marginTop: -20,
    zIndex: 10,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    gap: 10,
  },
  bottomSheetSearching: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    marginTop: 0,
    zIndex: 40,
    paddingTop: 0,
    overflow: 'hidden',
  },
  dragHandleArea: {
    height: 28,
    justifyContent: 'center',
  },
  sheetHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.borderSubtle,
    alignSelf: 'center',
    marginBottom: 2,
  },
  routeInputsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.container,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 8,
  },
  inputsColumn: {
    flex: 1,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 10,
  },
  pointDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  input: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 14,
    paddingVertical: 8,
  },
  inputDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: 20,
  },
  inlineIconBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swapBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.containerHi,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suggestionsWrap: {
    backgroundColor: colors.container,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    flexShrink: 1,
    overflow: 'hidden',
  },
  quickActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.containerHi,
    paddingHorizontal: 12,
    minHeight: 40,
    borderRadius: 10,
  },
  quickChipText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  dismissSearchBtn: {
    marginLeft: 'auto',
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  searchStatusText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  searchErrorText: {
    color: colors.warn,
    fontSize: 13,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  suggestionsList: {
    maxHeight: 240,
  },
  suggestionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  suggestionTextCol: {
    flex: 1,
  },
  suggestionTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  suggestionDetail: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 1,
  },
  routeSummary: {
    gap: 8,
    paddingTop: 2,
  },
  routeSummaryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  routeTitleCol: {
    flex: 1,
    gap: 2,
  },
  routeTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  routeSubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  avoidBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.containerHi,
    minHeight: 40,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  avoidBtnActive: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.primary,
    minHeight: 40,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  avoidBtnText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  avoidBtnActiveText: {
    color: colors.surface,
    fontSize: 13,
    fontWeight: '600',
  },
  signalBarTrack: {
    flexDirection: 'row',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    backgroundColor: colors.containerHi,
    gap: 2,
  },
  signalBarFill: {
    height: 6,
  },
  pressed: {
    opacity: 0.85,
  },
});
