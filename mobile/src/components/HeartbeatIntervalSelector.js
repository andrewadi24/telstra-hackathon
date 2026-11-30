import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors } from '../theme/colors';

const presets = [1, 5, 10, 15];

export function HeartbeatIntervalSelector({ heartbeat, onChangeInterval, started = true }) {
  const minutes = heartbeat.intervalMs / 60_000;
  const next = new Date(heartbeat.nextAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const value = Number(draft);
  const valid = /^\d+$/.test(draft ?? '') && value >= 1 && value <= 1440;
  const editing = Boolean(onChangeInterval) && draft !== null;

  function updateDraft(text) {
    setDraft(text);
    setError('');
  }

  async function save() {
    if (saving || !valid) return;
    setSaving(true);
    setError('');
    try {
      await onChangeInterval(value);
      setDraft(null);
    } catch (cause) {
      setError(`Couldn’t confirm the change. ${cause.message || 'Check your connection and try again.'}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.description}>
          <Text style={styles.heading}>Heartbeat · every {minutes} min</Text>
          <Text style={styles.detail}>{started ? `Next heartbeat at ${next}` : 'Starts with the trip'}</Text>
        </View>
        {onChangeInterval && !editing ? (
          <Pressable accessibilityRole="button" onPress={() => updateDraft(String(minutes))} style={styles.action}>
            <Text style={styles.actionText}>Edit interval</Text>
          </Pressable>
        ) : null}
      </View>
      {editing && (
        <View style={styles.editor}>
          <Text style={styles.detail}>Trip interval in minutes (1–1440)</Text>
          <View style={styles.choices}>
            {presets.map(option => (
              <Pressable key={option} accessibilityRole="button" accessibilityLabel={`${option} minutes`}
                accessibilityState={{ selected: value === option }} disabled={saving}
                style={[styles.choice, value === option && styles.selected]}
                onPress={() => updateDraft(String(option))}>
                <Text style={styles.heading}>{option} min</Text>
              </Pressable>
            ))}
          </View>
          <TextInput value={draft} editable={!saving} onChangeText={updateDraft} keyboardType="number-pad"
            accessibilityLabel="Trip heartbeat interval in minutes" selectTextOnFocus
            style={styles.input} />
          {(!valid || error) && (
            <Text accessibilityLiveRegion="polite" style={styles.error}>
              {error || 'Enter a whole number from 1 to 1440.'}
            </Text>
          )}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={saving} onPress={() => setDraft(null)} style={styles.action}>
              <Text style={styles.actionText}>Cancel</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={saving || !valid}
              style={[styles.save, (saving || !valid) && styles.disabled]} onPress={save}>
              <Text style={styles.heading}>{saving ? 'Saving…' : 'Save'}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginBottom: 14 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  description: { flex: 1, gap: 3 },
  heading: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  detail: { color: colors.textSecondary, fontSize: 13 },
  action: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 8 },
  actionText: { color: colors.primary, fontSize: 14, fontWeight: '600' },
  editor: { marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: colors.container, gap: 10 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 12, borderRadius: 8,
    borderWidth: 1, borderColor: colors.borderSubtle },
  selected: { backgroundColor: colors.navPill, borderColor: colors.primary },
  input: { color: colors.textPrimary, backgroundColor: colors.surface, borderRadius: 8,
    borderWidth: 1, borderColor: colors.borderSubtle, minHeight: 44, paddingHorizontal: 12 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
  save: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 18, borderRadius: 8, backgroundColor: colors.navPill },
  disabled: { opacity: 0.5 },
  error: { color: colors.danger, fontSize: 13 },
});
