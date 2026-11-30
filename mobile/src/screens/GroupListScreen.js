import { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { GroupsIcon, ScreenHeader } from "../components";
import { colors } from "../theme/colors";

const TRIP_STATE_TEXT = {
  not_started: "Waiting to start",
  in_progress: "Trip started",
  ended: "Trip ended",
};

export function GroupListScreen({
  groups,
  onOpenGroup,
  onCreate,
  onJoin,
  profile,
  onLogout,
  onAddEmergencyContact,
  setupMissing,
  onOpenSetup,
}) {
  const [form, setForm] = useState(null);
  const [groupName, setGroupName] = useState("");
  const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (saving) return;
    if (form === "create" ? !groupName.trim() : !code.trim()) {
      setError(
        form === "create" ? "Enter a group name." : "Enter the group code.",
      );
      return;
    }
    setSaving(true);
    setError("");
    try {
      if (form === "create") {
        await onCreate(groupName.trim());
      } else {
        await onJoin(code.trim().toUpperCase());
      }
      setForm(null);
    } catch (cause) {
      setError(cause.message || "Unable to reach the trip server.");
    } finally {
      setSaving(false);
    }
  }

  function chooseForm(next) {
    setError("");
    setForm(next);
  }

  return (
    <View style={styles.root}>
      <ScreenHeader
        title="Groups"
        rightAction={
          onLogout ? (
            <Pressable
              accessibilityRole="button"
              onPress={onLogout}
              hitSlop={8}
              style={({ pressed }) => [
                styles.logout,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.buttonText}>Log out</Text>
            </Pressable>
          ) : undefined
        }
      />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {profile ? (
          <Text style={styles.detail}>
            Signed in as {profile.name} · {profile.phone}
          </Text>
        ) : null}
        {onAddEmergencyContact ? (
          <Pressable
            accessibilityRole="button"
            onPress={onAddEmergencyContact}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <MaterialIcons name="warning" size={22} color={colors.warn} />
            <View style={styles.info}>
              <Text style={styles.name}>Emergency Contact</Text>
              <Text style={styles.detail}>Add a name and phone number</Text>
            </View>
            <MaterialIcons
              name="chevron-right"
              size={24}
              color={colors.textSecondary}
            />
          </Pressable>
        ) : null}
        {setupMissing ? (
          <Pressable
            accessibilityRole="button"
            onPress={onOpenSetup}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <MaterialIcons name="warning" size={22} color={colors.warn} />
            <View style={styles.info}>
              <Text style={styles.name}>Permissions Setup</Text>
              <Text style={styles.detail}>
                {`${setupMissing} ${setupMissing === 1 ? "setting" : "settings"} to turn on`}
              </Text>
            </View>
            <MaterialIcons
              name="chevron-right"
              size={24}
              color={colors.textSecondary}
            />
          </Pressable>
        ) : null}
        {!form ? (
          <View style={styles.buttons}>
            <Pressable
              accessibilityRole="button"
              onPress={() => chooseForm("create")}
              style={styles.button}
            >
              <Text style={styles.buttonText}>Create group</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => chooseForm("join")}
              style={styles.button}
            >
              <Text style={styles.buttonText}>Join group</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.form}>
            <Text style={styles.name}>
              {form === "create" ? "Create group" : "Join group"}
            </Text>
            <Text style={styles.detail}>
              {form === "create" ? "Group name" : "Group code"}
            </Text>
            {form === "create" ? (
              <TextInput
                accessibilityLabel="Group name"
                value={groupName}
                onChangeText={setGroupName}
                maxLength={80}
                placeholder="Group name"
                placeholderTextColor={colors.textSecondary}
                style={styles.input}
                editable={!saving}
              />
            ) : (
              <TextInput
                accessibilityLabel="Group code"
                value={code}
                onChangeText={setCode}
                maxLength={8}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="Enter group code"
                placeholderTextColor={colors.textSecondary}
                style={styles.input}
                editable={!saving}
              />
            )}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.buttons}>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => chooseForm(null)}
                style={styles.button}
              >
                <Text style={styles.buttonText}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={submit}
                style={styles.button}
              >
                <Text style={styles.buttonText}>
                  {saving ? "Saving…" : form === "create" ? "Create" : "Join"}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
        {groups.map((group) => (
          <Pressable
            key={group.id}
            accessibilityRole="button"
            onPress={() => onOpenGroup(group.id)}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <GroupsIcon color={colors.primary} />
            <View style={styles.info}>
              <Text style={styles.name}>{group.name}</Text>
              <Text style={styles.detail}>
                {TRIP_STATE_TEXT[group.state] ?? "Waiting to start"}
              </Text>
            </View>
            <MaterialIcons
              name="chevron-right"
              size={24}
              color={colors.textSecondary}
            />
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 16,
    backgroundColor: colors.container,
  },
  pressed: { backgroundColor: colors.containerHi },
  logout: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
    backgroundColor: colors.navPill,
    borderRadius: 12,
  },
  info: { flex: 1, gap: 4 },
  name: { color: colors.textPrimary, fontSize: 16, fontWeight: "600" },
  detail: { color: colors.textSecondary, fontSize: 13 },
  buttons: { flexDirection: "row", gap: 10, marginTop: 8 },
  button: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    backgroundColor: colors.navPill,
    borderRadius: 12,
  },
  buttonText: { color: colors.textPrimary, fontSize: 14, fontWeight: "600" },
  form: {
    padding: 16,
    gap: 10,
    borderRadius: 16,
    backgroundColor: colors.container,
  },
  input: {
    color: colors.textPrimary,
    backgroundColor: colors.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  error: { color: colors.danger, fontSize: 13 },
});
