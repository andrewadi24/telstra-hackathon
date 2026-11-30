import { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { CheckCircleIcon, ScreenHeader } from '../components';
import { colors } from '../theme/colors';

export function BackgroundSetupScreen({ items, missing, onRefresh, onClose }) {
  const busy = useRef(false); // Android shows one permission dialog at a time.
  const [error, setError] = useState('');

  async function run(item) {
    if (busy.current) return;
    busy.current = true;
    setError('');
    try {
      if (await item.run() === false) setError('This phone could not open that setting. Use "Open app settings" below.');
    } catch {
      setError('This phone could not open that setting. Use "Open app settings" below.');
    } finally {
      busy.current = false;
      onRefresh();
    }
  }

  return (
    <View style={styles.root}>
      <ScreenHeader title="Background check-ins" onBack={onClose} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.intro}>
          {missing
            ? 'Turn these on so your check-ins keep going when the app is closed or the screen is off.'
            : 'All set. Your check-ins keep going when the app is closed or the screen is off.'}
        </Text>
        {items.map(item => (
          <View key={item.key} style={styles.row}>
            {item.done
              ? <CheckCircleIcon size={24} />
              : <MaterialIcons name="radio-button-unchecked" size={24} color={colors.warn} accessible={false} />}
            <View style={styles.info}>
              <Text style={styles.title}>{item.title}</Text>
              <Text style={styles.detail}>{item.done ? 'On' : item.detail}</Text>
              {!item.done && (
                <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}: ${item.action}`}
                  accessibilityState={{ disabled: Boolean(item.disabled) }} disabled={item.disabled}
                  onPress={() => run(item)}
                  style={({ pressed }) => [styles.button, styles.inline, (pressed || item.disabled) && styles.faded]}>
                  <Text style={styles.buttonText}>{item.action}</Text>
                </Pressable>
              )}
            </View>
          </View>
        ))}
        {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
        <Text style={styles.detail}>
          Some phones (Samsung, Xiaomi, Oppo) also put unused apps to sleep. If check-ins stop, open the app
          settings and set Battery to Unrestricted.
        </Text>
        <Pressable accessibilityRole="button" onPress={() => Linking.openSettings()}
          style={({ pressed }) => [styles.button, pressed && styles.faded]}>
          <Text style={styles.buttonText}>Open app settings</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onClose}
          style={({ pressed }) => [styles.button, pressed && styles.faded]}>
          <Text style={styles.buttonText}>{missing ? 'Not now' : 'Done'}</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  intro: { color: colors.textPrimary, fontSize: 15, lineHeight: 21, marginBottom: 4 },
  row: { flexDirection: 'row', gap: 12, padding: 16, borderRadius: 16, backgroundColor: colors.container },
  info: { flex: 1, gap: 4 },
  title: { color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 13, lineHeight: 18 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16,
    backgroundColor: colors.navPill, borderRadius: 12 },
  inline: { alignSelf: 'flex-start', marginTop: 6 },
  faded: { opacity: 0.5 },
  buttonText: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  error: { color: colors.danger, fontSize: 13 },
});
