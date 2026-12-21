import { LoadingState } from "@/src/components/LoadingState";
import React, { useCallback, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { InboxPager } from "@/src/components/InboxPager";
import { errorMessage } from "@/src/components/LoadError";
import { light as C } from "@/src/theme/light";
import { timeAdjustments, timeHistory, type RecordedTimes, type TimeAdjustment, type TimeRecord } from "@/src/api/timeclock";

function date(iso: string) {
  return new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" });
}

function time(iso: string) {
  return new Date(iso).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

function range(start: string, end?: string | null) {
  if (!end) return time(start) + " – In progress";
  return time(start) + " – " + (date(start) !== date(end) ? date(end) + " · " : "") + time(end);
}

function hours(record: RecordedTimes) {
  return record.hours_worked == null ? "—" : record.hours_worked.toFixed(2) + " h";
}

function RecordSummary({ item }: { item: TimeRecord }) {
  return (
    <>
      <View style={s.row}>
        <Text style={s.secondary}>{date(item.clock_in)}</Text>
        <Text style={s.badge}>{item.master_approved_at ? "Approved by manager" : item.clock_out ? "Awaiting approval" : "On duty"}</Text>
      </View>
      <Text style={s.label}>{item.project?.name || item.site?.name || "Time entry"}</Text>
      {item.project?.name && item.site?.name ? <Text style={s.secondary}>{item.site.name}</Text> : null}
      <Text style={s.secondary}>{range(item.clock_in, item.clock_out)}</Text>
      <View style={[s.row, s.total]}>
        <Text style={s.secondary}>Worked hours</Text>
        <Text style={s.number}>{hours(item)}</Text>
      </View>
    </>
  );
}

function Adjustment({ change }: { change: TimeAdjustment }) {
  return (
    <View style={s.card}>
      <Text style={s.label}>Adjusted {date(change.changed_at)} · {time(change.changed_at)}</Text>
      {(["before", "after"] as const).map(key => {
        const record = change[key];
        return (
          <View key={key} style={s.total}>
            <View style={s.row}>
              <Text style={s.secondary}>{key === "before" ? "Before" : "After"}</Text>
              <Text style={s.label}>{hours(record)}</Text>
            </View>
            <Text style={s.secondary}>{date(record.clock_in)} · {range(record.clock_in, record.clock_out)}</Text>
          </View>
        );
      })}
    </View>
  );
}

export default function TimeHistory() {
  const router = useRouter();
  const { entryId } = useLocalSearchParams<{ entryId?: string }>();
  const [items, setItems] = useState<TimeRecord[]>([]);
  const [changes, setChanges] = useState<TimeAdjustment[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const before = history[history.length - 1];

  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const page = await timeHistory(entryId, before);
      const detail = entryId && page.entries.length ? await timeAdjustments(entryId, before) : null;
      if (request !== sequence.current) return;
      setItems(page.entries);
      setChanges(detail?.changes ?? []);
      setNext(detail ? detail.next_cursor : page.next_cursor);
    } catch (reason) {
      if (request === sequence.current) setError(errorMessage(reason, "Could not load time history."));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [before, entryId]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { sequence.current++; };
  }, [load]));

  const back = () => router.canGoBack() ? router.back() : router.replace("/(tabs)/profile");
  const entry = items[0];
  return (
    <SafeAreaView style={s.safe}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={s.action} onPress={back}>
          <Ionicons name="chevron-back" size={24} color={C.text} />
        </Pressable>
        <Text accessibilityRole="header" style={s.heading}>{entryId ? "Time entry" : "Time history"}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh time history" disabled={loading} onPress={load} style={s.action}>
          <Ionicons name="refresh" size={20} color={C.text} />
        </Pressable>
      </View>
      {loading ? <LoadingState title="Loading time history" detail="Getting your recorded hours." /> : (
        <ScrollView contentContainerStyle={s.content} key={before ?? "latest"}>
          {error ? (
            <View style={s.card}>
              <Text accessibilityRole="alert" style={s.secondary}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={load} style={s.action}><Text style={s.label}>Try again</Text></Pressable>
            </View>
          ) : !entry ? (
            <Text style={s.secondary}>{entryId ? "This time entry is unavailable." : before ? "No older entries." : "Your hours will appear here when you clock in."}</Text>
          ) : entryId ? (
            <>
              <View style={s.card} testID="time-entry-detail">
                <RecordSummary item={entry} />
                {entry.breaks?.map((br, i) => (
                  <Text style={s.secondary} key={i}>Break {i + 1} · {range(br.start, br.end)}</Text>
                ))}
                {entry.master_approved_at && <Text style={s.secondary}>Approved {date(entry.master_approved_at)} · {time(entry.master_approved_at)}</Text>}
              </View>
              {changes.map(change => <Adjustment key={change.id} change={change} />)}
              {entry.manually_adjusted && !changes.length && !before && <Text style={s.secondary}>No recorded time changes to show.</Text>}
            </>
          ) : items.map(item => (
            <Pressable key={item.id} accessibilityRole="button" style={s.card}
              onPress={() => router.push({ pathname: "/time-history", params: { entryId: item.id } })}>
              <RecordSummary item={item} />
              <View style={s.row}>
                <Text style={s.secondary}>{item.manually_adjusted ? "Review adjustments" : "View details"}</Text>
                <Ionicons name="chevron-forward" color={C.textSecondary} size={16} />
              </View>
            </Pressable>
          ))}
          <InboxPager history={history} next={error ? null : next} navigate={setHistory} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { paddingHorizontal: 10, minHeight: 58, alignItems: "center", flexDirection: "row" },
  heading: { color: C.text, fontSize: 20, fontWeight: "700", flex: 1 },
  content: { padding: 16, gap: 12, backgroundColor: C.chip, flexGrow: 1 },
  pad: { padding: 36 },
  action: { minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center" },
  card: { backgroundColor: C.card, padding: 17, gap: 10, borderColor: "#dedee3", borderRadius: 18, borderWidth: 1 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" },
  secondary: { color: C.textSecondary, fontSize: 14, lineHeight: 21 },
  label: { color: C.text, fontSize: 16, fontWeight: "600" },
  number: { fontSize: 20, fontWeight: "700", color: C.text, fontVariant: ["tabular-nums"] },
  total: { borderTopWidth: 1, borderColor: C.cardBorder, paddingTop: 12, gap: 6 },
  badge: { backgroundColor: C.chip, color: C.text, paddingHorizontal: 10, paddingVertical: 6,
    borderRadius: 14, fontSize: 12, fontWeight: "600" },
});
