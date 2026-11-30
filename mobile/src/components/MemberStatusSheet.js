import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { colors } from '../theme/colors';
import { AvatarWithStatus } from './AvatarWithStatus';
import { AlertTriangleIcon, CheckCircleIcon } from './Icons';
import { StatusBadge } from './StatusBadge';

const STATUS_DESCRIPTIONS = {
  off_route: {
    title: 'Off route',
    description:
      'Last reported location is outside the expected trip area. Check in or follow up with the member.',
  },
  no_signal: {
    title: 'Unreachable',
    description:
      'Check-ins are overdue or the network reported a loss of connection.',
  },
  no_signal_warning: {
    title: 'No signal',
    description: 'The phone reported no usable signal at its last check-in.',
  },
  unavailable: {
    title: 'Signal unavailable',
    description:
      'This phone has not reported a usable signal reading yet, so its signal strength is not known.',
  },
  low_battery: {
    title: 'Low battery',
    description: 'The phone reported low battery at its last check-in.',
  },
  weak: {
    title: 'Weak signal',
    description:
      'Intermittent connection. Location updates and check-in pings may be delayed.',
  },
  fair: {
    title: 'Fair signal',
    description:
      'Moderate connection. Periodic check-ins and location updates are working.',
  },
  good: {
    title: 'Good signal',
    description:
      'Strong connection with reliable live location and check-in updates.',
  },
};

function getLocationCoords(member) {
  const loc = member?.telemetry?.location;
  const lat = typeof member?.lat === 'number' ? member.lat : loc?.latitude;
  const lng = typeof member?.lng === 'number' ? member.lng : loc?.longitude;
  if (typeof lat === 'number' && typeof lng === 'number') {
    return { lat, lng };
  }
  return null;
}

function getLocationLabel(member) {
  const coordsObj = getLocationCoords(member);
  if (coordsObj) {
    const coords = `${coordsObj.lat.toFixed(4)}, ${coordsObj.lng.toFixed(4)}`;
    return member.location ? `${member.location} (${coords})` : coords;
  }
  if (member?.location) return member.location;
  return 'Unknown';
}

function getHeaderSubtitle(member) {
  const timeText =
    typeof member?.lastSeenMinutes === 'number'
      ? member.lastSeenMinutes > 0
        ? `${member.lastSeenMinutes} min ago`
        : 'Just now'
      : (member?.subtitle ?? '').split('·')[0].trim();
  return member?.isLeader && timeText ? `Trip leader · ${timeText}` : timeText;
}

const BACKDROP_OPACITY = 0.62;

export function MemberStatusSheet({
  member,
  stale = false,
  visible,
  onClose,
  onPing,
}) {
  const [pingSent, setPingSent] = useState(false);
  const { height: windowHeight } = useWindowDimensions();
  const translateY = useRef(new Animated.Value(0)).current;
  const closingRef = useRef(false);

  const animateOpen = useCallback(() => {
    closingRef.current = false;
    translateY.setValue(280);
    Animated.spring(translateY, {
      toValue: 0,
      bounciness: 3,
      speed: 16,
      useNativeDriver: true,
    }).start();
  }, [translateY]);

  const animateClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    Animated.timing(translateY, {
      toValue: 480,
      duration: 200,
      useNativeDriver: true,
    }).start(() => {
      closingRef.current = false;
      onClose?.();
    });
  }, [onClose, translateY]);

  const animateCloseRef = useRef(animateClose);
  animateCloseRef.current = animateClose;

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) =>
        gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        gesture.dy > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, gesture) => {
        if (gesture.dy > 0) {
          translateY.setValue(gesture.dy);
        }
      },
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy > 90 || gesture.vy > 0.6) {
          animateCloseRef.current();
        } else {
          Animated.spring(translateY, {
            toValue: 0,
            bounciness: 4,
            useNativeDriver: true,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateY, {
          toValue: 0,
          bounciness: 4,
          useNativeDriver: true,
        }).start();
      },
    })
  ).current;

  useEffect(() => {
    setPingSent(false);
    if (visible && Platform.OS === 'web') {
      animateOpen();
    }
  }, [member?.id, visible, animateOpen]);

  if (!member) return null;

  const statusInfo = STATUS_DESCRIPTIONS[member.badgeVariant] ?? STATUS_DESCRIPTIONS.good;
  const locationCoords = getLocationCoords(member);
  const locationLabel = getLocationLabel(member);

  const handleOpenGoogleMaps = () => {
    if (!locationCoords) return;
    const url = `https://www.google.com/maps/search/?api=1&query=${locationCoords.lat},${locationCoords.lng}`;
    Linking.openURL(url).catch(() => {});
  };

  const handlePing = () => {
    setPingSent(true);
    onPing?.(member);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onShow={animateOpen}
      onRequestClose={animateClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={animateClose}
          accessibilityRole="button"
          accessibilityLabel="Close member details"
        />
        <Animated.View
          style={[
            styles.sheet,
            { maxHeight: Math.round(windowHeight * 0.88), transform: [{ translateY }] },
          ]}
          {...panResponder.panHandlers}
        >
          <View style={styles.handle} />
          <ScrollView
            bounces={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.sheetScrollContent}
          >

          <View style={styles.headerRow}>
            <AvatarWithStatus initials={member.initials} size={46} />
            <View style={styles.headerInfo}>
              <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
                {member.name}
              </Text>
              <View style={styles.subtitleRow}>
                <Text
                  style={[styles.subtitle, stale && styles.subtitleStale]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {getHeaderSubtitle(member)}
                </Text>
                {stale ? <AlertTriangleIcon size={13} color={colors.warn} /> : null}
              </View>
            </View>
            <StatusBadge variant={member.badgeVariant} label={member.badgeLabel} />
          </View>

          <View style={styles.infoBox}>
            <Text style={styles.infoTitle}>
              {member.reason ? 'Status details' : `What ${statusInfo.title} means`}
            </Text>
            <Text style={styles.infoBody}>{member.reason || statusInfo.description}</Text>
            {member.recoveryNotice ? <Text style={styles.infoBody}>{member.recoveryNotice}</Text> : null}
          </View>

          <View style={styles.metaCard}>
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Last location</Text>
              <Text style={[styles.metaValue, styles.metaLocationValue]} numberOfLines={1}>
                {locationLabel}
              </Text>
            </View>
            {locationCoords ? (
              <Pressable
                onPress={handleOpenGoogleMaps}
                accessibilityRole="button"
                accessibilityLabel="Open last location in Google Maps"
                style={({ pressed }) => [styles.mapsButton, pressed && styles.pressed]}
              >
                <MaterialIcons name="open-in-new" size={16} color={colors.textPrimary} />
                <Text style={styles.mapsButtonText}>Open in Google Maps</Text>
              </Pressable>
            ) : null}
            <View style={styles.metaDivider} />
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>Check-in status</Text>
              <Text style={[styles.metaValue, stale && styles.subtitleStale]}>
                {stale ? 'Stale (10+ min ago)' : 'Recent'}
              </Text>
            </View>
          </View>

          <View style={styles.actions}>
            <Pressable
              onPress={handlePing}
              disabled={pingSent}
              accessibilityRole="button"
              accessibilityLabel={pingSent ? `Ping sent to ${member.name}` : `Ping ${member.name}`}
              style={({ pressed }) => [
                styles.pingButton,
                pingSent && styles.pingButtonSent,
                pressed && !pingSent && styles.pressed,
              ]}
            >
              {pingSent ? (
                <CheckCircleIcon size={18} color={colors.ok} />
              ) : null}
              <Text style={[styles.pingText, pingSent && styles.pingTextSent]}>
                {pingSent ? `Ping sent to ${member.name}` : `Ping ${member.name}`}
              </Text>
            </Pressable>

            <Pressable
              onPress={animateClose}
              accessibilityRole="button"
              style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
            >
              <Text style={styles.closeText}>Close</Text>
            </Pressable>
          </View>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: `rgba(0, 0, 0, ${BACKDROP_OPACITY})`,
  },
  backdrop: {
    flex: 1,
  },
  sheet: {
    backgroundColor: colors.container,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'ios' ? 36 : 28,
  },
  sheetScrollContent: {
    gap: 16,
    paddingTop: 12,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.borderSubtle,
    marginBottom: 4,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  headerInfo: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  name: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: '600',
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  subtitle: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontSize: 13,
  },
  subtitleStale: {
    color: colors.warn,
    fontWeight: '500',
  },
  infoBox: {
    backgroundColor: colors.containerHi,
    borderRadius: 12,
    padding: 14,
    gap: 4,
  },
  infoTitle: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  infoBody: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  metaCard: {
    backgroundColor: colors.containerHi,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
  },
  metaDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
  },
  metaLabel: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  metaValue: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  metaLocationValue: {
    flexShrink: 1,
  },
  mapsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.navPill,
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  mapsButtonText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  actions: {
    gap: 10,
    marginTop: 4,
  },
  pingButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: 12,
    minHeight: 48,
    paddingHorizontal: 16,
  },
  pingButtonSent: {
    backgroundColor: colors.navPill,
  },
  pingText: {
    color: colors.surface,
    fontSize: 15,
    fontWeight: '600',
  },
  pingTextSent: {
    color: colors.textPrimary,
  },
  closeButton: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    minHeight: 44,
    backgroundColor: colors.containerHi,
  },
  closeText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.85,
  },
});
