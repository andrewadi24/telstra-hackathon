import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MapIcon, ScreenHeader } from '../components';
import { colors } from '../theme/colors';

export function MapsScreen({ onBackToGroups }) {
  return (
    <View style={styles.root}>
      <ScreenHeader title="Maps" onBack={onBackToGroups} />
      <View style={styles.content}>
        <MapIcon size={36} color={colors.primary} />
        <Text style={styles.title}>Group Map</Text>
        <Text style={styles.subtitle}>
          Map view is not connected yet. Switch back to Groups to monitor member signal status.
        </Text>
        {onBackToGroups ? (
          <Pressable
            onPress={onBackToGroups}
            accessibilityRole="button"
            style={({ pressed }) => [styles.actionButton, pressed && styles.pressed]}
          >
            <Text style={styles.actionButtonText}>Back to Groups</Text>
          </Pressable>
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
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 12,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  actionButton: {
    marginTop: 8,
    backgroundColor: colors.navPill,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 44,
    justifyContent: 'center',
  },
  actionButtonText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.85,
  },
});
