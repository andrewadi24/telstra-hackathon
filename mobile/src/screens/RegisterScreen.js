import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { AuthField } from "../components/AuthField";
import { AuthLayout } from "../components/AuthLayout";
import { saveSession } from "../session";
import { api } from "../tripClient";
import { colors } from "../theme/colors";
import { authErrorMessage } from "./LoginScreen";

export function RegisterScreen({ onShowLogin }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const phoneInput = useRef(null);
  const passwordInput = useRef(null);

  async function submit() {
    if (saving) return;
    if (!name.trim() || !phone.trim() || !password) {
      setError("Complete every field.");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      // The server logs you in as part of registering. saveSession notifies App.js.
      await saveSession(
        await api("/auth/register", {
          name: name.trim(),
          phone: phone.trim(),
          password,
        }),
      );
    } catch (cause) {
      setError(authErrorMessage(cause));
      setSaving(false);
    }
  }

  return (
    <AuthLayout
      title="Create account"
      subtitle="Your phone number is how your group knows it is you."
      footer={
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={onShowLogin}
          style={styles.link}
        >
          <Text style={styles.linkText}>
            Already registered? <Text style={styles.linkStrong}>Log in</Text>
          </Text>
        </Pressable>
      }
    >
      <AuthField
        label="Name"
        value={name}
        onChangeText={setName}
        maxLength={80}
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        editable={!saving}
        returnKeyType="next"
        onSubmitEditing={() => phoneInput.current?.focus()}
      />
      <AuthField
        ref={phoneInput}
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
        placeholder="At least 6 characters"
        autoComplete="new-password"
        textContentType="newPassword"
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
          {saving ? "Creating account…" : "Create account"}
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
