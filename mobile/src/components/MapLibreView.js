import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { colors } from '../theme/colors';

function buildMapHtml(initialCenter, initialState) {
  const lat = initialCenter?.latitude ?? -37.8136;
  const lng = initialCenter?.longitude ?? 144.9631;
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
    .sim-hiker {
      width: 30px;
      height: 30px;
      border: 3px solid #FFFFFF;
      color: #FFFFFF;
      font-size: 9px;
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
      var hikerMarker = null;
      var coverage = null; // sent once from React Native, kept for style changes
      var outages = { type: 'FeatureCollection', features: [] }; // areas reported affected now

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

      var lastRouteKey = '';
      var lastRouteAttributed = false;

      // Corner rounding, for drawing only: status lookups use the exact shapes. Each corner becomes
      // a curve that starts up to CORNER_CUT_METERS (never more than half the side) back along
      // both sides, so no edge moves by more than half the cut: 40 m, less than half a map cell.
      var CORNER_CUT_METERS = 80;

      function roundRing(ring, bbox) {
        var kx = 111320 * Math.cos(((bbox[1] + bbox[3]) / 2) * Math.PI / 180); // metres per degree
        var ky = 110574;
        function onBoxEdge(p) {
          return Math.abs(p[0] - bbox[0]) < 1e-6 || Math.abs(p[0] - bbox[2]) < 1e-6 ||
                 Math.abs(p[1] - bbox[1]) < 1e-6 || Math.abs(p[1] - bbox[3]) < 1e-6;
        }
        // The point on the side from p towards q where the curve starts.
        function back(p, q) {
          var length = Math.hypot((q[0] - p[0]) * kx, (q[1] - p[1]) * ky);
          var t = length ? Math.min(CORNER_CUT_METERS / length, 0.5) : 0;
          return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        }
        var count = ring.length - 1; // the last point repeats the first
        var out = [];
        for (var i = 0; i < count; i++) {
          var corner = ring[i];
          var a = back(corner, ring[(i + count - 1) % count]);
          var b = back(corner, ring[(i + 1) % count]);
          var shift = Math.hypot(((a[0] + b[0]) / 2 - corner[0]) * kx,
                                 ((a[1] + b[1]) / 2 - corner[1]) * ky) / 2;
          // Leave nearly straight points, and the cut along the edge of the data area, as they are.
          if (shift < 2 || onBoxEdge(corner)) {
            out.push(corner);
            continue;
          }
          for (var step = 0; step <= 4; step++) {
            var s = step / 4, u = 1 - s;
            out.push([u * u * a[0] + 2 * u * s * corner[0] + s * s * b[0],
                      u * u * a[1] + 2 * u * s * corner[1] + s * s * b[1]]);
          }
        }
        out.push(out[0]);
        return out;
      }

      function roundCorners(collection, bbox) {
        return {
          type: 'FeatureCollection',
          features: collection.features.map(function (feature) {
            var polygons = feature.geometry.coordinates.map(function (rings) {
              return rings.map(function (ring) { return roundRing(ring, bbox); });
            });
            return { type: 'Feature', properties: {},
                     geometry: { type: 'MultiPolygon', coordinates: polygons } };
          })
        };
      }

      // The first text layer of the current style. Coverage goes under it so names stay readable.
      function firstLabelLayerId() {
        var layers = map.getStyle().layers || [];
        for (var i = 0; i < layers.length; i++) {
          if (layers[i].type === 'symbol') return layers[i].id;
        }
        return undefined;
      }

      function addCoverageLayers() {
        if (!coverage || map.getSource('coverage-gaps')) return;
        var west = coverage.bbox[0], south = coverage.bbox[1];
        var east = coverage.bbox[2], north = coverage.bbox[3];
        var areaRing = [[west, south], [west, north], [east, north], [east, south], [west, south]];
        var worldRing = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];

        map.addSource('coverage-gaps', {
          type: 'geojson', data: coverage.gaps, attribution: coverage.attribution
        });
        // The whole world with the data area cut out of it.
        map.addSource('coverage-outside', {
          type: 'geojson',
          data: { type: 'Feature', properties: {},
                  geometry: { type: 'Polygon', coordinates: [worldRing, areaRing] } }
        });
        map.addSource('coverage-area', {
          type: 'geojson',
          data: { type: 'Feature', properties: {},
                  geometry: { type: 'LineString', coordinates: areaRing } }
        });

        // Outage shading stays on top, even when the coverage arrives after it.
        var below = map.getLayer('outage-fill') ? 'outage-fill' : firstLabelLayerId();
        [
          { id: 'coverage-outside-fill', type: 'fill', source: 'coverage-outside',
            paint: { 'fill-color': '#5B655E', 'fill-opacity': 0.35 } },
          { id: 'coverage-gaps-fill', type: 'fill', source: 'coverage-gaps',
            paint: { 'fill-color': '#FF443A', 'fill-opacity': 0.34 } },
          { id: 'coverage-gaps-edge', type: 'line', source: 'coverage-gaps',
            layout: { 'line-join': 'round' },
            paint: { 'line-color': '#D92D20', 'line-width': 1, 'line-opacity': 0.7 } },
          { id: 'coverage-area-edge', type: 'line', source: 'coverage-area',
            paint: { 'line-color': '#3F4A43', 'line-width': 2, 'line-dasharray': [2, 2] } }
        ].forEach(function (layer) { map.addLayer(layer, below); });
      }

      function applyCoverageVisibility(state) {
        if (!map.getLayer('coverage-gaps-fill')) return;
        ['coverage-outside-fill', 'coverage-gaps-fill', 'coverage-gaps-edge', 'coverage-area-edge']
          .forEach(function (id) {
            map.setLayoutProperty(id, 'visibility', state.showCoverage ? 'visible' : 'none');
          });
      }

      function showOutages() {
        var source = map.getSource('outages');
        if (source) {
          source.setData(outages);
          return;
        }
        var below = firstLabelLayerId();
        map.addSource('outages', { type: 'geojson', data: outages });
        map.addLayer({ id: 'outage-fill', type: 'fill', source: 'outages',
                       paint: { 'fill-color': '#FF8A1F', 'fill-opacity': 0.3 } }, below);
        map.addLayer({ id: 'outage-edge', type: 'line', source: 'outages',
                       layout: { 'line-join': 'round' },
                       paint: { 'line-color': '#E8590C', 'line-width': 2 } }, below);
      }

      function addRouteLayers(data, attributed) {
        var source = { type: 'geojson', data: data };
        if (attributed) {
          source.attribution = 'Routing by <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS</a> · ' +
                               '<a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Fix the map</a>';
        }
        map.addSource('route-segments', source);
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
              ['get', 'status'],
              'gap', '#FF5252',
              'unknown', '#8A948D',
              '#1FA463'
            ],
            'line-width': 4.5,
            'line-opacity': 0.96
          }
        });
      }

      function renderOverlays(state) {
        if (!state || !styleReady) return;
        addCoverageLayers();
        applyCoverageVisibility(state);
        if (!map.getSource('outages')) showOutages();

        var attributed = Boolean(state.routeAttributed);
        var routeKey = JSON.stringify([state.routeSegments || [], attributed]);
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
                properties: { status: seg.status }
              });
            });
          }
          var routeSrc = map.getSource('route-segments');
          // Attribution is part of the source. Recreate the source only when its credit changes.
          if (routeSrc && (!routeFeatures.length || attributed !== lastRouteAttributed)) {
            map.removeLayer('route-line');
            map.removeLayer('route-casing');
            map.removeSource('route-segments');
            routeSrc = null;
          }
          if (routeFeatures.length) {
            var routeData = { type: 'FeatureCollection', features: routeFeatures };
            if (routeSrc) routeSrc.setData(routeData);
            else addRouteLayers(routeData, attributed);
          }
          lastRouteAttributed = attributed;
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

        var hiker = state.simulatedHiker;
        if (hiker) {
          if (!hikerMarker) {
            var hEl = document.createElement('div');
            hEl.className = 'pin-badge sim-hiker';
            hEl.textContent = 'SIM';
            hikerMarker = new maplibregl.Marker({ element: hEl })
              .setLngLat([hiker.longitude, hiker.latitude])
              .addTo(map);
          } else {
            hikerMarker.setLngLat([hiker.longitude, hiker.latitude]);
          }
          hikerMarker.getElement().style.background =
            hiker.status === 'gap' ? '#D92D20' : '#12804A';
        } else if (hikerMarker) {
          hikerMarker.remove();
          hikerMarker = null;
        }

        if (state.cameraRequest && state.cameraRequest.id !== lastCameraId) {
          lastCameraId = state.cameraRequest.id;
          var cam = state.cameraRequest;
          if (Array.isArray(cam.bounds) && cam.bounds.length >= 2) {
            var bounds = new maplibregl.LngLatBounds();
            cam.bounds.forEach(function (b) { bounds.extend([b.longitude, b.latitude]); });
            map.fitBounds(bounds, {
              padding: cam.padding || { top: 80, bottom: 80, left: 48, right: 64 },
              maxZoom: 16
            });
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
        lastRouteKey = '';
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

      });

      map.on('dragstart', function () {
        post({ type: 'userPan' });
      });

      window.__setCoverage = function (data) {
        try {
          data.gaps = roundCorners(data.gaps, data.bbox);
          coverage = data;
          renderOverlays(latestState);
        } catch (err) {
          post({ type: 'mapError', message: 'Coverage layer error: ' + (err && err.message) });
        }
      };

      window.__setOutages = function (data) {
        try {
          outages = data;
          if (styleReady) showOutages();
        } catch (err) {
          post({ type: 'mapError', message: 'Outage layer error: ' + (err && err.message) });
        }
      };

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
  coverage = null,
  showCoverage = true,
  outageAreas = null,
  routeSegments = [],
  routeAttributed = false,
  startPoint = null,
  destinationPoint = null,
  userLocation = null,
  simulatedHiker = null,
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
        showCoverage,
        routeSegments,
        routeAttributed,
        startPoint,
        destinationPoint,
        userLocation,
        simulatedHiker,
        cameraRequest,
      }),
    [reloadNonce]
  );

  const mapState = useMemo(
    () => ({
      mapStyle,
      showCoverage,
      routeSegments,
      routeAttributed,
      startPoint,
      destinationPoint,
      userLocation,
      simulatedHiker,
      cameraRequest,
    }),
    [
      mapStyle,
      showCoverage,
      routeSegments,
      routeAttributed,
      startPoint,
      destinationPoint,
      userLocation,
      simulatedHiker,
      cameraRequest,
    ]
  );

  useEffect(() => {
    if (!ready || !webViewRef.current) return;
    const payload = JSON.stringify(mapState);
    webViewRef.current.injectJavaScript(`window.__updateMapState(${payload}); true;`);
  }, [ready, mapState]);

  // The layers are large and never change, so they are sent once per page load rather than
  // with every state update.
  useEffect(() => {
    if (!ready || !coverage || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.__setCoverage(${JSON.stringify(coverage)}); true;`
    );
  }, [ready, coverage]);

  // Suburb outlines are large too, so they are only sent when they change.
  useEffect(() => {
    if (!ready || !outageAreas || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.__setOutages(${JSON.stringify(outageAreas)}); true;`
    );
  }, [ready, outageAreas]);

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
