import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { AuthField } from "../components/AuthField";
import { AuthLayout } from "../components/AuthLayout";
import { API_URL } from "../config";
import { saveSession } from "../session";
import { api } from "../tripClient";
import { colors } from "../theme/colors";

export function authErrorMessage(cause) {
  // fetch rejects with a TypeError when offline and an AbortError after our 8 second timeout.
  if (cause?.status == null)
    return `Unable to reach the trip server at ${API_URL}. Check your connection and try again.`;
  return cause.message || "Something went wrong. Try again.";
}

export function LoginScreen({ onShowRegister }) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const passwordInput = useRef(null);

  async function submit() {
    if (saving) return;
    if (!phone.trim() || !password) {
      setError("Enter your phone number and password.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      // saveSession notifies App.js, which then swaps this screen for the app.
      await saveSession(
        await api("/auth/login", { phone: phone.trim(), password }),
      );
    } catch (cause) {
      setError(authErrorMessage(cause));
      setSaving(false);
    }
  }

  return (
    <AuthLayout
      title="Log in"
      subtitle="Use the phone number you registered with."
      footer={
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={onShowRegister}
          style={styles.link}
        >
          <Text style={styles.linkText}>
            No account? <Text style={styles.linkStrong}>Create one</Text>
          </Text>
        </Pressable>
      }
    >
      <AuthField
        label="Phone number"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        editable={!saving}
        returnKeyType="next"
        onSubmitEditing={() => passwordInput.current?.focus()}
      />
      <AuthField
        ref={passwordInput}
        label="Password"
        secure
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        textContentType="password"
        editable={!saving}
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable
        accessibilityRole="button"
        disabled={saving}
        onPress={submit}
        style={({ pressed }) => [
          styles.button,
          (pressed || saving) && styles.buttonPressed,
        ]}
      >
        <Text style={styles.buttonText}>
          {saving ? "Logging in…" : "Log in"}
        </Text>
      </Pressable>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
    paddingHorizontal: 12,
    backgroundColor: colors.primary,
    borderRadius: 12,
  },
  buttonPressed: { opacity: 0.7 },
  buttonText: { color: colors.surface, fontSize: 15, fontWeight: "600" },
  error: { color: colors.danger, fontSize: 13 },
  link: { alignItems: "center", minHeight: 44, justifyContent: "center" },
  linkText: { color: colors.textSecondary, fontSize: 14 },
  linkStrong: { color: colors.primary, fontWeight: "600" },
});
