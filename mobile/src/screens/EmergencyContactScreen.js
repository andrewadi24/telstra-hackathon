import { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ScreenHeader } from "../components";
import { AuthField } from "../components/AuthField";
import { updateProfile } from "../session";
import { api } from "../tripClient";
import { colors } from "../theme/colors";

export function EmergencyContactScreen({ profile, onClose, onSaved }) {
  const [name, setName] = useState(profile.emergencyContactName ?? "");
  const [phone, setPhone] = useState(profile.emergencyContactPhone ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const phoneInput = useRef(null);

  async function submit() {
    if (saving) return;
    if (!name.trim() || !phone.trim()) {
      setError("Enter their name and phone number.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      // The server checks the number and stores it as +61412345678. updateProfile notifies App.js,
      // which hides the prompt on the group list.
      await updateProfile(
        await api(
          "/me",
          {
            emergencyContactName: name.trim(),
            emergencyContactPhone: phone.trim(),
          },
          "PATCH",
        ),
      );
      onSaved();
    } catch (cause) {
      setError(
        cause.status == null
          ? "Unable to reach the trip server. Check your connection and try again."
          : cause.message,
      );
      setSaving(false);
    }
  }

  return (
    <View style={styles.root}>
      <ScreenHeader title="Emergency contact" onBack={onClose} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.intro}>
          Choose someone who is not hiking with you. The app does not contact
          them automatically yet.
        </Text>
        <View style={styles.card}>
          <AuthField
            label="Contact name"
            value={name}
            onChangeText={setName}
            maxLength={80}
            autoCapitalize="words"
            editable={!saving}
            returnKeyType="next"
            onSubmitEditing={() => phoneInput.current?.focus()}
          />
          <AuthField
            ref={phoneInput}
            label="Contact phone number"
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            editable={!saving}
            returnKeyType="done"
            onSubmitEditing={submit}
          />
          {error ? (
            <Text accessibilityLiveRegion="polite" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            disabled={saving}
            onPress={submit}
            style={({ pressed }) => [
              styles.button,
              (pressed || saving) && styles.faded,
            ]}
          >
            <Text style={styles.buttonText}>
              {saving ? "Saving…" : "Save contact"}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  intro: {
    color: colors.textPrimary,
    fontSize: 15,
    lineHeight: 21,
    marginBottom: 4,
  },
  card: {
    padding: 16,
    gap: 10,
    borderRadius: 16,
    backgroundColor: colors.container,
  },
  button: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
    paddingHorizontal: 12,
    backgroundColor: colors.primary,
    borderRadius: 12,
  },
  faded: { opacity: 0.7 },
  buttonText: { color: colors.surface, fontSize: 15, fontWeight: "600" },
  error: { color: colors.danger, fontSize: 13 },
});
