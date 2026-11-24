import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LeafletMapView } from '../components';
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

export function MapsScreen({ onBackToGroups }) {
  const [userLocation, setUserLocation] = useState(null);
  const [userSignal, setUserSignal] = useState(null);
  const [locationDenied, setLocationDenied] = useState(false);

  const [startPoint, setStartPoint] = useState(null);
  const [destinationPoint, setDestinationPoint] = useState(null);
  const [startQuery, setStartQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [plannerOpen, setPlannerOpen] = useState(false);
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
  const [mapStyle, setMapStyle] = useState('topo');
  const [statusNotice, setStatusNotice] = useState(null);

  const cameraCounter = useRef(0);
  const [cameraRequest, setCameraRequest] = useState(null);

  const requestCamera = useCallback((cam) => {
    cameraCounter.current += 1;
    setCameraRequest({ id: cameraCounter.current, ...cam });
  }, []);

  useEffect(() => {
    let active = true;
    let watcher;

    async function initLocation() {
      try {
        const { granted } = await Location.requestForegroundPermissionsAsync();
        if (!active) return;
        if (!granted) {
          setLocationDenied(true);
          return;
        }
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
          accuracy: Location.Accuracy.Balanced,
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
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 5000,
            distanceInterval: 10,
          },
          ({ coords }) => {
            if (!active) return;
            setUserLocation({
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: coords.accuracy ?? 25,
            });
            setStatusNotice(null);
          }
        );
      } catch {
        if (active) setLocationDenied(true);
      }
    }

    initLocation();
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
      watcher?.remove();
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

  const anchorCenter = useMemo(
    () => startPoint ?? userLocation ?? DEFAULT_CENTER,
    [startPoint, userLocation]
  );

  const zones = useMemo(
    () => buildNetworkZones(anchorCenter, [], userLocation, userSignal),
    [anchorCenter, userLocation, userSignal]
  );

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
      setRouteData({
        ...fetched,
        analysis,
        usedDetour: Boolean(detour),
      });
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
  }, [startPoint, destinationPoint, avoidDeadzones, zones, requestCamera]);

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
    if ((field === 'start' && destinationPoint) || (field === 'dest' && startPoint)) {
      setPlannerOpen(false);
    }
  }

  function handleUseCurrentLocation(field) {
    if (!userLocation) {
      setStatusNotice('GPS is not ready yet. Use "Pick on map" or search.');
      return;
    }
    applyPoint(field, {
      latitude: userLocation.latitude,
      longitude: userLocation.longitude,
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
    const { status, deadzoneHits, weakHits } = routeData.analysis;
    if (status === 'deadzone') {
      return {
        tone: 'danger',
        title: `Crosses ${deadzoneHits.length} deadzone${deadzoneHits.length > 1 ? 's' : ''}`,
      };
    }
    if (status === 'weak') {
      return {
        tone: 'warn',
        title: `Crosses ${weakHits.length} weak-signal area${weakHits.length > 1 ? 's' : ''}`,
      };
    }
    return {
      tone: 'ok',
      title: routeData.usedDetour ? 'Detour avoids deadzones' : 'Good signal along route',
    };
  }, [routeData]);

  const summaryPillLabel = destinationPoint
    ? `${startPoint?.label ?? 'Start'} → ${destinationPoint.label}`
    : 'Set start & destination';

  return (
    <View style={styles.root}>
      <LeafletMapView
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

      <View style={styles.topOverlay} pointerEvents="box-none">
        <View style={styles.topBarRow} pointerEvents="box-none">
          {onBackToGroups ? (
            <Pressable
              onPress={onBackToGroups}
              accessibilityRole="button"
              accessibilityLabel="Back to Groups"
              style={({ pressed }) => [styles.circleBtn, pressed && styles.pressed]}
            >
              <MaterialIcons name="arrow-back" size={20} color={colors.textPrimary} />
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              setPlannerOpen((open) => !open);
              setActiveField(null);
            }}
            accessibilityRole="button"
            accessibilityLabel="Plan route"
            style={({ pressed }) => [styles.searchPill, pressed && styles.pressed]}
          >
            <MaterialIcons name="search" size={18} color={colors.primary} />
            <Text style={styles.searchPillText} numberOfLines={1}>
              {summaryPillLabel}
            </Text>
            <MaterialIcons
              name={plannerOpen ? 'expand-less' : 'expand-more'}
              size={20}
              color={colors.textSecondary}
            />
          </Pressable>
        </View>

        {plannerOpen ? (
          <View style={styles.plannerCard}>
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
        ) : null}

        {plannerOpen && activeField ? (
          <View style={styles.suggestionsCard}>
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
                  setPlannerOpen(false);
                  Keyboard.dismiss();
                }}
                accessibilityRole="button"
                style={({ pressed }) => [styles.quickChip, pressed && styles.pressed]}
              >
                <MaterialIcons name="place" size={16} color={colors.primary} />
                <Text style={styles.quickChipText}>Pick on map</Text>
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
                  <MaterialIcons name="location-on" size={20} color={colors.textSecondary} />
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
                      <MaterialIcons name="terrain" size={20} color={colors.primary} />
                      <View style={styles.suggestionTextCol}>
                        <Text style={styles.suggestionTitle}>{wp.label}</Text>
                        <Text style={styles.suggestionDetail}>{wp.detail}</Text>
                      </View>
                    </Pressable>
                  ))
                : null}
            </ScrollView>
          </View>
        ) : null}

        {pickMode ? (
          <View style={styles.pickBanner}>
            <Text style={styles.pickBannerText}>
              Tap on map to set {pickMode === 'start' ? 'Starting point' : 'Destination'}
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
              Location off. Use "Pick on map" or search to set your start.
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

      <View style={styles.rightControls}>
        <Pressable
          onPress={() =>
            setMapStyle((s) => (s === 'topo' ? 'dark' : s === 'dark' ? 'street' : 'topo'))
          }
          accessibilityRole="button"
          accessibilityLabel={`Map style: ${mapStyle}`}
          style={({ pressed }) => [styles.circleBtn, pressed && styles.pressed]}
        >
          <MaterialIcons name="layers" size={20} color={colors.textPrimary} />
        </Pressable>

        <Pressable
          onPress={() => setShowSignalLayer((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={showSignalLayer ? 'Hide signal heatmap' : 'Show signal heatmap'}
          style={({ pressed }) => [
            styles.circleBtn,
            showSignalLayer && styles.circleBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <MaterialIcons
            name="cell-tower"
            size={20}
            color={showSignalLayer ? colors.surface : colors.textPrimary}
          />
        </Pressable>

        <Pressable
          onPress={async () => {
            if (userLocation) {
              setFollowSelf(true);
              setStatusNotice(null);
              requestCamera({
                latitude: userLocation.latitude,
                longitude: userLocation.longitude,
                zoom: 15,
              });
              return;
            }
            setStatusNotice('Checking GPS...');
            try {
              const { granted } = await Location.requestForegroundPermissionsAsync();
              if (!granted) {
                setLocationDenied(true);
                setStatusNotice(null);
                return;
              }
              const pos =
                (await Location.getLastKnownPositionAsync().catch(() => null)) ||
                (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }).catch(
                  () => null
                ));
              if (pos?.coords) {
                const fix = {
                  latitude: pos.coords.latitude,
                  longitude: pos.coords.longitude,
                  accuracy: pos.coords.accuracy ?? 35,
                };
                setUserLocation(fix);
                setFollowSelf(true);
                setStatusNotice(null);
                requestCamera({ latitude: fix.latitude, longitude: fix.longitude, zoom: 15 });
              } else {
                setStatusNotice(
                  'No GPS fix yet. On an emulator, set a location in Extended Controls (...) > Location.'
                );
              }
            } catch {
              setStatusNotice('Unable to read GPS location.');
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Center on my location"
          style={({ pressed }) => [
            styles.circleBtn,
            followSelf && styles.circleBtnActive,
            pressed && styles.pressed,
          ]}
        >
          <MaterialIcons
            name="my-location"
            size={20}
            color={followSelf ? colors.surface : colors.textPrimary}
          />
        </Pressable>
      </View>

      <View style={styles.bottomStack} pointerEvents="box-none">
        {showSignalLayer ? (
          <View style={styles.gradientLegendBar}>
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

        {routeData && routeSignalBanner ? (
          <View style={styles.bottomSheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.bottomHeader}>
              <View style={styles.bottomTitleCol}>
                <Text style={styles.bottomTitle}>
                  {formatDuration(routeData.durationSeconds)} · {formatDistance(routeData.distanceMeters)}
                  {routeData.isFallback ? ' (Direct)' : ''}
                </Text>
                <Text
                  style={[
                    styles.bottomSubtitle,
                    routeSignalBanner.tone === 'danger' && { color: colors.danger },
                    routeSignalBanner.tone === 'warn' && { color: colors.warn },
                    routeSignalBanner.tone === 'ok' && { color: colors.ok },
                  ]}
                >
                  {routeSignalBanner.title}
                </Text>
              </View>
              {routing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Pressable
                  onPress={handleClearRoute}
                  accessibilityRole="button"
                  accessibilityLabel="Close route"
                  style={styles.closeBtn}
                >
                  <MaterialIcons name="close" size={20} color={colors.textPrimary} />
                </Pressable>
              )}
            </View>

            {routeData.analysis?.breakdown ? (
              <View style={styles.signalBarTrack}>
                {(['good', 'fair', 'weak', 'no_signal']).map((key) => {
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

            <Pressable
              onPress={() => setAvoidDeadzones((v) => !v)}
              accessibilityRole="button"
              style={({ pressed }) => [
                avoidDeadzones ? styles.primaryBtn : styles.secondaryBtn,
                pressed && styles.pressed,
              ]}
            >
              <MaterialIcons
                name="shield"
                size={18}
                color={avoidDeadzones ? colors.surface : colors.textPrimary}
              />
              <Text style={avoidDeadzones ? styles.primaryBtnText : styles.secondaryBtnText}>
                {avoidDeadzones ? 'Avoiding deadzones' : 'Avoid deadzones'}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  topOverlay: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 68,
    gap: 8,
  },
  topBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  circleBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(27, 33, 29, 0.94)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  searchPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    backgroundColor: 'rgba(27, 33, 29, 0.94)',
    borderWidth: 1,
    borderColor: colors.borderSubtle,
  },
  searchPillText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  plannerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(27, 33, 29, 0.96)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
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
  suggestionsCard: {
    backgroundColor: 'rgba(27, 33, 29, 0.97)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    maxHeight: 220,
    overflow: 'hidden',
  },
  quickActionRow: {
    flexDirection: 'row',
    gap: 8,
    padding: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.containerHi,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    minHeight: 44,
  },
  quickChipText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  searchStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  searchStatusText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  searchErrorText: {
    color: colors.warn,
    fontSize: 13,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  suggestionsList: {
    maxHeight: 150,
  },
  suggestionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 48,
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
    marginTop: 2,
  },
  rightControls: {
    position: 'absolute',
    right: 12,
    top: 12,
    gap: 8,
  },
  pickBanner: {
    backgroundColor: 'rgba(27, 33, 29, 0.96)',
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
    backgroundColor: 'rgba(27, 33, 29, 0.96)',
    borderColor: colors.warn,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  noticeText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 13,
    lineHeight: 18,
  },
  bottomStack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 10,
  },
  gradientLegendBar: {
    marginHorizontal: 12,
    marginBottom: 12,
    backgroundColor: 'rgba(27, 33, 29, 0.94)',
    borderColor: colors.borderSubtle,
    borderWidth: 1,
    borderRadius: 12,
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
  bottomSheet: {
    backgroundColor: colors.container,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    gap: 10,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.borderSubtle,
    alignSelf: 'center',
  },
  bottomHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  bottomTitleCol: {
    flex: 1,
    gap: 2,
  },
  bottomTitle: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: '700',
  },
  bottomSubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.containerHi,
    alignItems: 'center',
    justifyContent: 'center',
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
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  primaryBtnText: {
    color: colors.surface,
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.containerHi,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 16,
  },
  secondaryBtnText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.85,
  },
});
