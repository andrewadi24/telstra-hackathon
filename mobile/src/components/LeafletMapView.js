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

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <style>
    html, body, #map {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #0F1511;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .leaflet-control-attribution {
      background: rgba(15, 21, 17, 0.78) !important;
      color: #A8B3AC !important;
      font-size: 10px !important;
    }
    .leaflet-control-attribution a {
      color: #92D5AC !important;
    }
    .pin-badge {
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: 999px;
      font-weight: 700;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
      user-select: none;
    }
    .leaflet-popup-content-wrapper, .leaflet-popup-tip {
      background: #1B211D;
      color: #E6ECE8;
      border: 1px solid #2C332E;
    }
    .leaflet-popup-content {
      margin: 8px 12px;
      font-size: 12px;
      line-height: 1.4;
    }
    .muted-tiles .leaflet-tile-pane {
      filter: saturate(20%) contrast(90%) brightness(104%);
    }
    .dark-tiles .leaflet-tile-pane {
      filter: grayscale(100%) invert(100%) brightness(88%) contrast(92%);
    }
  </style>
</head>
<body class="muted-tiles">
  <div id="map"></div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script>
    (function () {
      var SIGNAL_META = ${signalMetaJson};
      function post(payload) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      }

      if (typeof L === 'undefined') {
        post({ type: 'mapError', message: 'Map library could not load. Check your internet connection.' });
        return;
      }

      var map = L.map('map', {
        zoomControl: false,
        attributionControl: true
      }).setView([${lat}, ${lng}], 14);

      var tileLayers = {
        topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
          maxZoom: 17,
          attribution: '&copy; OpenStreetMap &copy; OpenTopoMap'
        }),
        street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors'
        }),
        dark: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap contributors'
        })
      };

      var activeStyle = '${initialState?.mapStyle || 'topo'}';
      function applyTileFilter(style) {
        document.body.classList.remove('dark-tiles', 'muted-tiles');
        if (style === 'dark') {
          document.body.classList.add('dark-tiles');
        } else if (style === 'topo') {
          document.body.classList.add('muted-tiles');
        }
      }
      applyTileFilter(activeStyle);
      (tileLayers[activeStyle] || tileLayers.topo).addTo(map);

      var heatmapZones = [];
      var showHeatmap = true;

      var SignalHeatmapLayer = L.Layer.extend({
        onAdd: function (m) {
          this._map = m;
          this._canvas = L.DomUtil.create('canvas', 'leaflet-heatmap-layer');
          this._canvas.style.position = 'absolute';
          this._canvas.style.pointerEvents = 'none';
          this._canvas.style.zIndex = '250';
          m.getPanes().overlayPane.appendChild(this._canvas);
          m.on('moveend zoomend resize', this._redraw, this);
          this._redraw();
        },
        onRemove: function (m) {
          m.off('moveend zoomend resize', this._redraw, this);
          if (this._canvas && this._canvas.parentNode) {
            this._canvas.parentNode.removeChild(this._canvas);
          }
        },
        _redraw: function () {
          if (!this._map || !this._canvas) return;
          var size = this._map.getSize();
          var topLeft = this._map.containerPointToLayerPoint([0, 0]);
          L.DomUtil.setPosition(this._canvas, topLeft);
          this._canvas.width = size.x;
          this._canvas.height = size.y;
          var ctx = this._canvas.getContext('2d');
          ctx.clearRect(0, 0, size.x, size.y);
          if (!showHeatmap || !heatmapZones.length) return;

          var centerLat = this._map.getCenter().lat;
          var metersPerPixel = (40075016.686 * Math.abs(Math.cos((centerLat * Math.PI) / 180))) /
            Math.pow(2, this._map.getZoom() + 8);

          heatmapZones.forEach(function (z) {
            var pt = this._map.latLngToContainerPoint([z.latitude, z.longitude]);
            var rPx = Math.max(28, (z.radiusMeters || 250) / metersPerPixel);
            var grad = ctx.createRadialGradient(pt.x, pt.y, rPx * 0.08, pt.x, pt.y, rPx);
            var rgb = '117, 219, 155';
            var alpha = 0.44;
            if (z.level === 'no_signal') {
              rgb = '255, 68, 58';
              alpha = 0.58;
            } else if (z.level === 'weak') {
              rgb = '255, 186, 59';
              alpha = 0.50;
            } else if (z.level === 'fair') {
              rgb = '146, 213, 172';
              alpha = 0.36;
            }
            grad.addColorStop(0, 'rgba(' + rgb + ', ' + alpha + ')');
            grad.addColorStop(0.55, 'rgba(' + rgb + ', ' + (alpha * 0.55).toFixed(2) + ')');
            grad.addColorStop(1, 'rgba(' + rgb + ', 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, rPx, 0, Math.PI * 2);
            ctx.fill();
          }, this);
        }
      });

      var heatmapLayer = new SignalHeatmapLayer().addTo(map);
      var zoneLayer = L.layerGroup().addTo(map);
      var routeLayer = L.layerGroup().addTo(map);
      var markerLayer = L.layerGroup().addTo(map);
      var userLayer = L.layerGroup().addTo(map);

      var lastCameraId = null;

      map.on('click', function (e) {
        post({
          type: 'mapTap',
          latitude: e.latlng.lat,
          longitude: e.latlng.lng
        });
      });

      map.on('dragstart', function () {
        post({ type: 'userPan' });
      });

      function statusRingColor(status) {
        if (status === 'danger') return '#FF5252';
        if (status === 'warn') return '#FFBA3B';
        return '#75DB9B';
      }

      window.__updateMapState = function (state) {
        if (!state) return;
        try {
          if (state.mapStyle && state.mapStyle !== activeStyle && tileLayers[state.mapStyle]) {
            if (tileLayers[activeStyle]) {
              map.removeLayer(tileLayers[activeStyle]);
            }
            tileLayers[state.mapStyle].addTo(map);
            activeStyle = state.mapStyle;
            applyTileFilter(activeStyle);
          }

          showHeatmap = Boolean(state.showSignalLayer);
          heatmapZones = Array.isArray(state.zones) ? state.zones : [];
          heatmapLayer._redraw();

          zoneLayer.clearLayers();
          if (state.showSignalLayer && Array.isArray(state.zones)) {
            state.zones.forEach(function (z) {
              var meta = SIGNAL_META[z.level] || SIGNAL_META.fair;
              var hitTarget = L.circle([z.latitude, z.longitude], {
                radius: z.radiusMeters || 200,
                color: 'transparent',
                weight: 0,
                fillColor: 'transparent',
                fillOpacity: 0
              });
              hitTarget.bindPopup(
                '<strong>' + (z.name || 'Coverage zone') + '</strong><br/>' +
                meta.label + (z.isDemo ? ' (Demo)' : ' (Live check-in)')
              );
              hitTarget.addTo(zoneLayer);
            });
          }

        routeLayer.clearLayers();
        if (Array.isArray(state.routeSegments) && state.routeSegments.length > 0) {
          state.routeSegments.forEach(function (seg) {
            if (!seg.coordinates || seg.coordinates.length < 2) return;
            var latlngs = seg.coordinates.map(function (c) { return [c.latitude, c.longitude]; });
            L.polyline(latlngs, {
              color: '#0F1511',
              weight: 8,
              opacity: 0.75,
              lineCap: 'round',
              lineJoin: 'round'
            }).addTo(routeLayer);

            var segColor = '#92D5AC';
            var dash = null;
            if (seg.level === 'no_signal') {
              segColor = '#FF5252';
              dash = '8 6';
            } else if (seg.level === 'weak') {
              segColor = '#FFBA3B';
            }

            L.polyline(latlngs, {
              color: segColor,
              weight: 4.5,
              opacity: 0.95,
              dashArray: dash,
              lineCap: 'round',
              lineJoin: 'round'
            }).addTo(routeLayer);
          });
        }

        markerLayer.clearLayers();

        if (state.startPoint) {
          var startIcon = L.divIcon({
            className: '',
            iconSize: [30, 30],
            iconAnchor: [15, 15],
            html: '<div class="pin-badge" style="width:30px;height:30px;background:#75DB9B;color:#0F1511;border:2px solid #0F1511;font-size:13px;">S</div>'
          });
          L.marker([state.startPoint.latitude, state.startPoint.longitude], { icon: startIcon })
            .bindPopup('<strong>Start:</strong> ' + (state.startPoint.label || 'Starting point'))
            .addTo(markerLayer);
        }

        if (state.destinationPoint) {
          var destIcon = L.divIcon({
            className: '',
            iconSize: [30, 30],
            iconAnchor: [15, 15],
            html: '<div class="pin-badge" style="width:30px;height:30px;background:#FFBA3B;color:#0F1511;border:2px solid #FFFFFF;font-size:13px;">D</div>'
          });
          L.marker([state.destinationPoint.latitude, state.destinationPoint.longitude], { icon: destIcon })
            .bindPopup('<strong>Destination:</strong> ' + (state.destinationPoint.label || 'Destination'))
            .addTo(markerLayer);
        }

        userLayer.clearLayers();
        if (state.userLocation) {
          if (state.userLocation.accuracy && state.userLocation.accuracy < 300) {
            L.circle([state.userLocation.latitude, state.userLocation.longitude], {
              radius: state.userLocation.accuracy,
              color: 'rgba(146, 213, 172, 0.5)',
              weight: 1,
              fillColor: 'rgba(146, 213, 172, 0.15)',
              fillOpacity: 1
            }).addTo(userLayer);
          }
          var selfIcon = L.divIcon({
            className: '',
            iconSize: [18, 18],
            iconAnchor: [9, 9],
            html: '<div style="width:18px;height:18px;border-radius:9px;background:#92D5AC;border:3px solid #FFFFFF;box-shadow:0 1px 4px rgba(0,0,0,0.6);"></div>'
          });
          L.marker([state.userLocation.latitude, state.userLocation.longitude], { icon: selfIcon })
            .bindPopup('<strong>Your location</strong>')
            .addTo(userLayer);
        }

        if (state.cameraRequest && state.cameraRequest.id !== lastCameraId) {
          lastCameraId = state.cameraRequest.id;
          var cam = state.cameraRequest;
          if (Array.isArray(cam.bounds) && cam.bounds.length >= 2) {
            var latLngBounds = L.latLngBounds(cam.bounds.map(function (b) { return [b.latitude, b.longitude]; }));
            map.fitBounds(latLngBounds, { padding: [48, 48], maxZoom: 16 });
          } else if (typeof cam.latitude === 'number' && typeof cam.longitude === 'number') {
            map.setView([cam.latitude, cam.longitude], cam.zoom || map.getZoom(), { animate: true });
          }
        }
        } catch (err) {
          post({ type: 'mapError', message: err && err.message ? err.message : 'Map update error' });
        }
      };

      var initialState = ${initialStateJson};
      if (initialState) {
        window.__updateMapState(initialState);
      }
      post({ type: 'mapReady' });
    })();
  </script>
</body>
</html>`;
}

export function LeafletMapView({
  initialCenter,
  mapStyle = 'dark',
  showSignalLayer = true,
  zones = [],
  routeSegments = [],
  startPoint = null,
  destinationPoint = null,
  members = [],
  followedMemberId = null,
  userLocation = null,
  cameraRequest = null,
  onMapTap,
  onMemberPress,
  onUserPan,
}) {
  const webViewRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const html = useMemo(() => buildMapHtml(initialCenter, {
    mapStyle,
    showSignalLayer,
    zones,
    routeSegments,
    startPoint,
    destinationPoint,
    members,
    followedMemberId,
    userLocation,
    cameraRequest,
  }), [reloadNonce]);

  const mapState = useMemo(
    () => ({
      mapStyle,
      showSignalLayer,
      zones,
      routeSegments,
      startPoint,
      destinationPoint,
      members,
      followedMemberId,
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
      members,
      followedMemberId,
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
      } else if (msg.type === 'memberPress') {
        onMemberPress?.(msg.memberId);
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
        onMessage={handleMessage}
        onError={() => setLoadError('Unable to render the map view.')}
      />

      {!ready && !loadError ? (
        <View style={styles.overlay} pointerEvents="none">
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.overlayText}>Loading trail map...</Text>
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
