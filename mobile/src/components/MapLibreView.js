import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { SIGNAL_META } from '../mapUtils';
import { colors } from '../theme/colors';

function buildMapHtml(initialCenter, initialState) {
  const lat = initialCenter?.latitude ?? -37.8136;
  const lng = initialCenter?.longitude ?? 144.9631;
  const signalMetaJson = JSON.stringify(SIGNAL_META);
  const initialStateJson = JSON.stringify(initialState ?? null);
  const initialStyle = initialState?.mapStyle || 'positron';

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link href="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css" rel="stylesheet" />
  <style>
    html, body, #map {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #0F1511;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .maplibregl-ctrl-attrib {
      background: rgba(15, 21, 17, 0.72) !important;
      color: #A8B3AC !important;
      font-size: 9px !important;
    }
    .maplibregl-ctrl-attrib a {
      color: #92D5AC !important;
    }
    .pin-badge {
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 999px;
      font-weight: 700;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
      user-select: none;
    }
    .user-dot {
      width: 16px;
      height: 16px;
      border-radius: 999px;
      background: #2F80ED;
      border: 3px solid #FFFFFF;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
    }
    .maplibregl-popup-content {
      background: #1B211D;
      color: #E6ECE8;
      border: 1px solid #2C332E;
      border-radius: 10px;
      padding: 8px 12px;
      font-size: 12px;
      line-height: 1.4;
    }
    .maplibregl-popup-tip {
      border-top-color: #1B211D !important;
      border-bottom-color: #1B211D !important;
    }
    .maplibregl-popup-close-button {
      color: #A8B3AC;
      font-size: 16px;
      padding: 2px 6px;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <script src="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js"></script>
  <script>
    (function () {
      var SIGNAL_META = ${signalMetaJson};
      var STYLES = {
        positron: 'https://tiles.openfreemap.org/styles/positron',
        liberty: 'https://tiles.openfreemap.org/styles/liberty',
        fiord: 'https://tiles.openfreemap.org/styles/fiord'
      };

      function post(payload) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      }

      if (typeof maplibregl === 'undefined') {
        post({ type: 'mapError', message: 'Map library could not load. Check your internet connection.' });
        return;
      }

      var activeStyle = '${initialStyle}';
      var latestState = ${initialStateJson};
      var lastCameraId = null;
      var styleReady = false;

      var startMarker = null;
      var destMarker = null;
      var userMarker = null;
      var activePopup = null;

      var map = new maplibregl.Map({
        container: 'map',
        style: STYLES[activeStyle] || STYLES.positron,
        center: [${lng}, ${lat}],
        zoom: 14,
        attributionControl: false,
        antialias: false,
        fadeDuration: 0,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
        maxTileCacheSize: 50
      });

      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

      var lastZonesKey = '';
      var lastRouteKey = '';
      var lastVisibility = null;

      function emptyFC() {
        return { type: 'FeatureCollection', features: [] };
      }

      function ensureLayers() {
        if (!map.getSource('signal-zones')) {
          map.addSource('signal-zones', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'signal-zones-heat',
            type: 'circle',
            source: 'signal-zones',
            paint: {
              'circle-radius': [
                'interpolate',
                ['exponential', 2],
                ['zoom'],
                10, ['/', ['get', 'radiusMeters'], 121],
                14, ['/', ['get', 'radiusMeters'], 7.56],
                18, ['/', ['get', 'radiusMeters'], 0.47]
              ],
              'circle-color': [
                'match',
                ['get', 'level'],
                'no_signal', '#FF443A',
                'weak', '#FFBA3B',
                'fair', '#92D5AC',
                '#75DB9B'
              ],
              'circle-opacity': [
                'match',
                ['get', 'level'],
                'no_signal', 0.48,
                'weak', 0.42,
                'fair', 0.30,
                0.36
              ],
              'circle-blur': 0.65
            }
          });
        }

        if (!map.getSource('route-segments')) {
          map.addSource('route-segments', { type: 'geojson', data: emptyFC() });
          map.addLayer({
            id: 'route-casing',
            type: 'line',
            source: 'route-segments',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#0F1511',
              'line-width': 7.5,
              'line-opacity': 0.8
            }
          });
          map.addLayer({
            id: 'route-line',
            type: 'line',
            source: 'route-segments',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': [
                'match',
                ['get', 'level'],
                'no_signal', '#FF5252',
                'weak', '#FFBA3B',
                '#75DB9B'
              ],
              'line-width': 4.5,
              'line-opacity': 0.96
            }
          });
        }
      }

      function renderOverlays(state) {
        if (!state || !styleReady) return;
        ensureLayers();

        var wantVisible = state.showSignalLayer ? 'visible' : 'none';
        if (wantVisible !== lastVisibility && map.getLayer('signal-zones-heat')) {
          lastVisibility = wantVisible;
          map.setLayoutProperty('signal-zones-heat', 'visibility', wantVisible);
        }

        var zonesKey = JSON.stringify(state.zones || []);
        if (zonesKey !== lastZonesKey) {
          lastZonesKey = zonesKey;
          var zoneFeatures = (state.zones || []).map(function (z) {
            return {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [z.longitude, z.latitude] },
              properties: {
                id: z.id || '',
                name: z.name || 'Coverage zone',
                level: z.level || 'fair',
                radiusMeters: z.radiusMeters || 240,
                isDemo: Boolean(z.isDemo)
              }
            };
          });
          var zoneSrc = map.getSource('signal-zones');
          if (zoneSrc) {
            zoneSrc.setData({ type: 'FeatureCollection', features: zoneFeatures });
          }
        }

        var routeKey = JSON.stringify(state.routeSegments || []);
        if (routeKey !== lastRouteKey) {
          lastRouteKey = routeKey;
          var routeFeatures = [];
          if (Array.isArray(state.routeSegments)) {
            state.routeSegments.forEach(function (seg) {
              if (!seg.coordinates || seg.coordinates.length < 2) return;
              routeFeatures.push({
                type: 'Feature',
                geometry: {
                  type: 'LineString',
                  coordinates: seg.coordinates.map(function (c) { return [c.longitude, c.latitude]; })
                },
                properties: { level: seg.level || 'good' }
              });
            });
          }
          var routeSrc = map.getSource('route-segments');
          if (routeSrc) {
            routeSrc.setData({ type: 'FeatureCollection', features: routeFeatures });
          }
        }

        if (state.startPoint) {
          if (!startMarker) {
            var sEl = document.createElement('div');
            sEl.className = 'pin-badge';
            sEl.style.cssText = 'width:28px;height:28px;background:#75DB9B;color:#0F1511;border:2px solid #FFFFFF;font-size:12px;';
            sEl.textContent = 'S';
            startMarker = new maplibregl.Marker({ element: sEl })
              .setLngLat([state.startPoint.longitude, state.startPoint.latitude])
              .addTo(map);
          } else {
            startMarker.setLngLat([state.startPoint.longitude, state.startPoint.latitude]);
          }
        } else if (startMarker) {
          startMarker.remove();
          startMarker = null;
        }

        if (state.destinationPoint) {
          if (!destMarker) {
            var dEl = document.createElement('div');
            dEl.className = 'pin-badge';
            dEl.style.cssText = 'width:30px;height:30px;background:#FFBA3B;color:#0F1511;border:2px solid #FFFFFF;font-size:12px;';
            dEl.textContent = 'D';
            destMarker = new maplibregl.Marker({ element: dEl })
              .setLngLat([state.destinationPoint.longitude, state.destinationPoint.latitude])
              .addTo(map);
          } else {
            destMarker.setLngLat([state.destinationPoint.longitude, state.destinationPoint.latitude]);
          }
        } else if (destMarker) {
          destMarker.remove();
          destMarker = null;
        }

        if (state.userLocation) {
          if (!userMarker) {
            var uEl = document.createElement('div');
            uEl.className = 'user-dot';
            userMarker = new maplibregl.Marker({ element: uEl })
              .setLngLat([state.userLocation.longitude, state.userLocation.latitude])
              .addTo(map);
          } else {
            userMarker.setLngLat([state.userLocation.longitude, state.userLocation.latitude]);
          }
        } else if (userMarker) {
          userMarker.remove();
          userMarker = null;
        }

        if (state.cameraRequest && state.cameraRequest.id !== lastCameraId) {
          lastCameraId = state.cameraRequest.id;
          var cam = state.cameraRequest;
          if (Array.isArray(cam.bounds) && cam.bounds.length >= 2) {
            var bounds = new maplibregl.LngLatBounds();
            cam.bounds.forEach(function (b) { bounds.extend([b.longitude, b.latitude]); });
            map.fitBounds(bounds, { padding: { top: 80, bottom: 80, left: 48, right: 64 }, maxZoom: 16 });
          } else if (typeof cam.latitude === 'number' && typeof cam.longitude === 'number') {
            map.easeTo({
              center: [cam.longitude, cam.latitude],
              zoom: cam.zoom || map.getZoom(),
              duration: 450
            });
          }
        }
      }

      map.on('style.load', function () {
        styleReady = true;
        lastZonesKey = '';
        lastRouteKey = '';
        lastVisibility = null;
        renderOverlays(latestState);
        post({ type: 'mapReady' });
      });

      map.on('error', function (e) {
        if (!styleReady && e && e.error && e.error.message) {
          post({ type: 'mapError', message: 'Unable to load vector map tiles.' });
        }
      });

      map.on('click', function (e) {
        post({
          type: 'mapTap',
          latitude: e.lngLat.lat,
          longitude: e.lngLat.lng
        });

        if (styleReady && map.getLayer('signal-zones-heat')) {
          var feats = map.queryRenderedFeatures(e.point, { layers: ['signal-zones-heat'] });
          if (feats && feats.length > 0) {
            var props = feats[0].properties;
            var meta = SIGNAL_META[props.level] || SIGNAL_META.fair;
            if (activePopup) activePopup.remove();
            activePopup = new maplibregl.Popup({ closeButton: true, maxWidth: '220px' })
              .setLngLat(e.lngLat)
              .setHTML(
                '<strong>' + props.name + '</strong><br/>' +
                meta.label + (props.isDemo ? ' (Demo)' : ' (Live)')
              )
              .addTo(map);
          }
        }
      });

      map.on('dragstart', function () {
        post({ type: 'userPan' });
      });

      window.__updateMapState = function (state) {
        if (!state) return;
        try {
          latestState = state;
          if (state.mapStyle && state.mapStyle !== activeStyle && STYLES[state.mapStyle]) {
            activeStyle = state.mapStyle;
            styleReady = false;
            // Without diff: false MapLibre patches the style in place, drops our layers and never
            // fires style.load again, which leaves the overlays stuck.
            map.setStyle(STYLES[activeStyle], { diff: false });
            return;
          }
          renderOverlays(state);
        } catch (err) {
          post({ type: 'mapError', message: err && err.message ? err.message : 'Map update error' });
        }
      };
    })();
  </script>
</body>
</html>`;
}

export function MapLibreView({
  initialCenter,
  mapStyle = 'positron',
  showSignalLayer = true,
  zones = [],
  routeSegments = [],
  startPoint = null,
  destinationPoint = null,
  userLocation = null,
  cameraRequest = null,
  onMapTap,
  onUserPan,
}) {
  const webViewRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const html = useMemo(
    () =>
      buildMapHtml(initialCenter, {
        mapStyle,
        showSignalLayer,
        zones,
        routeSegments,
        startPoint,
        destinationPoint,
        userLocation,
        cameraRequest,
      }),
    [reloadNonce]
  );

  const mapState = useMemo(
    () => ({
      mapStyle,
      showSignalLayer,
      zones,
      routeSegments,
      startPoint,
      destinationPoint,
      userLocation,
      cameraRequest,
    }),
    [
      mapStyle,
      showSignalLayer,
      zones,
      routeSegments,
      startPoint,
      destinationPoint,
      userLocation,
      cameraRequest,
    ]
  );

  useEffect(() => {
    if (!ready || !webViewRef.current) return;
    const payload = JSON.stringify(mapState);
    webViewRef.current.injectJavaScript(`window.__updateMapState(${payload}); true;`);
  }, [ready, mapState]);

  function handleMessage(event) {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'mapReady') {
        setReady(true);
        setLoadError(null);
      } else if (msg.type === 'mapError') {
        setLoadError(msg.message || 'Map failed to load.');
      } else if (msg.type === 'mapTap') {
        onMapTap?.({ latitude: msg.latitude, longitude: msg.longitude });
      } else if (msg.type === 'userPan') {
        onUserPan?.();
      }
    } catch {
      // Ignore malformed messages from WebView.
    }
  }

  return (
    <View style={styles.container}>
      <WebView
        key={reloadNonce}
        ref={webViewRef}
        source={{ html, baseUrl: 'https://telstra-hackathon.local/' }}
        style={styles.webview}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        androidLayerType="hardware"
        onMessage={handleMessage}
        onError={() => setLoadError('Unable to render the map view.')}
      />

      {!ready && !loadError ? (
        <View style={styles.overlay} pointerEvents="none">
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.overlayText}>Loading vector map...</Text>
        </View>
      ) : null}

      {loadError ? (
        <View style={styles.overlay}>
          <Text style={styles.errorTitle}>Map unavailable</Text>
          <Text style={styles.overlayText}>{loadError}</Text>
          <Pressable
            onPress={() => {
              setLoadError(null);
              setReady(false);
              setReloadNonce((n) => n + 1);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
          >
            <Text style={styles.retryText}>Retry map</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  webview: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 10,
  },
  errorTitle: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  overlayText: {
    color: colors.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  retryButton: {
    marginTop: 6,
    backgroundColor: colors.navPill,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 44,
    justifyContent: 'center',
  },
  retryText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.85,
  },
});
