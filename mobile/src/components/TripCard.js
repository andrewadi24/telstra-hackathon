import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useEffect, useState } from "react";
import { Pressable, Share, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme/colors";

// 65 seconds is "1:05" and just over an hour is "1:00:05".
function formatElapsed(milliseconds) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

// Its own component, so the tick every second redraws only this text. It counts from the server's
// start time on this phone's clock, so it stays right after the app has been closed.
function ElapsedTime({ startedAt }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return (
    <Text
      accessibilityLabel={`Elapsed time ${formatElapsed(now - startedAt)}`}
      style={styles.elapsedValue}
    >
      {formatElapsed(now - startedAt)}
    </Text>
  );
}

// The trip's state and what the viewer can do about it. `onStartTrip` and `onEndTrip` are only
// passed to the leader, and only while that action is possible.
export function TripCard({
  groupName,
  joinCode,
  state,
  startedAt,
  leaderName,
  onStartTrip,
  onEndTrip,
}) {
  const [sharedRecently, setSharedRecently] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState("");

  let title = "Trip started";
  let detail = null;
  if (state === "ended") {
    title = "Trip ended";
    detail = "Check-ins and alerts have stopped.";
  } else if (state === "not_started") {
    if (onStartTrip) {
      title = "Start trip";
      detail =
        "Start when everyone is ready. Check-ins begin for the whole group.";
    } else {
      title = "Waiting for trip to start";
      detail = `${leaderName || "The trip leader"} will start the trip.`;
    }
  }

  async function shareCode() {
    try {
      await Share.share({
        message: `Join "${groupName}" with group code: ${joinCode}`,
      });
      setSharedRecently(true);
      setTimeout(() => setSharedRecently(false), 2500);
    } catch {
      // User dismissed share sheet.
    }
  }

  async function startTrip() {
    if (starting || !onStartTrip) return;
    setStarting(true);
    setStartError("");
    try {
      await onStartTrip();
    } catch (cause) {
      setStartError(cause.message || "Unable to start the trip.");
    } finally {
      setStarting(false);
    }
  }

  async function endTrip() {
    if (ending || !onEndTrip) return;
    setEnding(true);
    setEndError("");
    try {
      await onEndTrip();
      setConfirmEnd(false);
    } catch (cause) {
      setEndError(cause.message || "Unable to end the trip.");
    } finally {
      setEnding(false);
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.heading}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{title}</Text>
          {state === "in_progress" && startedAt ? (
            <ElapsedTime startedAt={startedAt} />
          ) : null}
        </View>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      </View>

      {/* An ended trip cannot be joined, so its code is no use. */}
      {joinCode && state !== "ended" ? (
        <View style={styles.codeRow}>
          <View style={styles.codeCol}>
            <Text style={styles.detail}>Group code</Text>
            <Text style={styles.codeValue}>{joinCode}</Text>
          </View>
          <Pressable
            onPress={shareCode}
            accessibilityRole="button"
            accessibilityLabel="Share group code"
            style={({ pressed }) => [
              styles.shareBtn,
              pressed && styles.pressed,
            ]}
          >
            <MaterialIcons name="share" size={16} color={colors.surface} />
            <Text style={styles.shareBtnText}>
              {sharedRecently ? "Shared" : "Share code"}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {onStartTrip ? (
        <>
          <Pressable
            accessibilityRole="button"
            disabled={starting}
            onPress={startTrip}
            style={({ pressed }) => [
              styles.actionBtn,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.actionBtnText}>
              {starting ? "Starting…" : "Start trip"}
            </Text>
          </Pressable>
          {startError ? (
            <Text accessibilityLiveRegion="polite" style={styles.errorText}>
              {startError}
            </Text>
          ) : null}
        </>
      ) : null}

      {onEndTrip ? (
        confirmEnd ? (
          <View style={styles.confirmation}>
            <Text style={styles.detail}>
              End the trip only when everyone is back. Check-ins and alerts stop
              for the whole group, and the trip cannot be restarted.
            </Text>
            {endError ? (
              <Text accessibilityLiveRegion="polite" style={styles.errorText}>
                {endError}
              </Text>
            ) : null}
            <View style={styles.confirmActions}>
              <Pressable
                accessibilityRole="button"
                disabled={ending}
                style={({ pressed }) => [
                  styles.cancelBtn,
                  pressed && styles.pressed,
                ]}
                onPress={() => setConfirmEnd(false)}
              >
                <Text style={styles.actionBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={ending}
                style={({ pressed }) => [
                  styles.endBtn,
                  pressed && styles.pressed,
                ]}
                onPress={endTrip}
              >
                <Text style={styles.endBtnText}>
                  {ending ? "Ending…" : "End for everyone"}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setEndError("");
              setConfirmEnd(true);
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              styles.endTripBtn,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.actionBtnText, styles.endTripBtnText]}>
              End trip
            </Text>
          </Pressable>
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.container,
    borderRadius: 16,
    padding: 14,
    marginBottom: 20,
    gap: 12,
  },
  heading: { gap: 4 },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: "600",
    flexShrink: 1,
  },
  detail: { color: colors.textSecondary, fontSize: 13, lineHeight: 19 },
  elapsedValue: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  codeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  codeCol: { gap: 2 },
  codeValue: {
    color: colors.primary,
    fontSize: 16,
    fontWeight: "700",
    letterSpacing: 0.8,
  },
  shareBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: 12,
  },
  shareBtnText: { color: colors.surface, fontSize: 13, fontWeight: "600" },
  actionBtn: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.navPill,
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 16,
  },
  actionBtnText: { color: colors.textPrimary, fontSize: 14, fontWeight: "600" },
  endTripBtn: { backgroundColor: colors.dangerBgTransparent },
  endTripBtnText: { color: colors.danger },
  confirmation: { gap: 12 },
  confirmActions: { flexDirection: "row", gap: 10 },
  cancelBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.containerHi,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  endBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.dangerBg,
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  endBtnText: { color: colors.white, fontSize: 14, fontWeight: "600" },
  errorText: { color: colors.danger, fontSize: 13 },
  pressed: { opacity: 0.85 },
});
