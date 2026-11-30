import { forwardRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { colors } from '../theme/colors';

// A label above an input, in the same style as the group forms. Set `secure` for a password
// field, which gets a show/hide toggle.
export const AuthField = forwardRef(function AuthField({ label, secure, ...props }, ref) {
  const [hidden, setHidden] = useState(true);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput ref={ref} accessibilityLabel={label} placeholderTextColor={colors.textSecondary}
          style={styles.input} autoCapitalize="none" autoCorrect={false}
          secureTextEntry={secure && hidden} {...props} />
        {secure ? (
          <Pressable accessibilityRole="button" accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            hitSlop={8} onPress={() => setHidden(value => !value)} style={styles.toggle}>
            <MaterialIcons name={hidden ? 'visibility' : 'visibility-off'} size={22} color={colors.textSecondary} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  field: { gap: 6 },
  label: { color: colors.textSecondary, fontSize: 13 },
  inputRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    borderRadius: 8, borderWidth: 1, borderColor: colors.borderSubtle, minHeight: 44 },
  input: { flex: 1, color: colors.textPrimary, minHeight: 44, paddingHorizontal: 12 },
  toggle: { paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
});
