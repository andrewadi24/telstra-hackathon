import { KeyboardAvoidingView, Platform, ScrollView, StatusBar as RNStatusBar, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/colors';

// Shared frame for the login and register screens: title, a card for the form, and a footer line.
export function AuthLayout({ title, subtitle, children, footer }) {
  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight ?? 0 : 44;
  return (
    <KeyboardAvoidingView style={[styles.root, { paddingTop: topInset }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.heading}>
          <Text style={styles.title}>{title}</Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
        <View style={styles.card}>{children}</View>
        {footer}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 24, gap: 20 },
  heading: { gap: 6, paddingHorizontal: 4 },
  title: { color: colors.textPrimary, fontSize: 28, fontWeight: '600', letterSpacing: 0.1 },
  subtitle: { color: colors.textSecondary, fontSize: 14 },
  card: { padding: 16, gap: 10, borderRadius: 16, backgroundColor: colors.container },
});
