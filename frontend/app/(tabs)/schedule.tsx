import { LoadingState } from "@/src/components/LoadingState";
import { readSchedule, type ScheduleShift } from "@/src/api/schedule";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl, Animated } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { light } from "@/src/theme/light";
import { api } from "@/src/api/client";
import { assignmentDetails, deviceTimeZone } from "@/src/utils/assignment";
import { addDays, groupScheduleDays, moveMonth, startOfDay } from "@/src/utils/scheduleDays";
import { formatShiftRange, isShiftRate } from "@/src/utils/format";
import { tap } from "@/src/utils/haptics";
import { errorMessage, LoadError } from "@/src/components/LoadError";

type ViewMode = "week" | "month" | "calendar";

function isSameDay(a: Date, b: Date): boolean { return a.toDateString() === b.toDateString(); }
function dateKey(d: Date): string { return d.toDateString(); }
function fmtWeekRange(start: Date, end: Date): string {
  const last = addDays(end, -1);
  const sameMonth = start.getMonth() === last.getMonth();
  const s = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const e = last.toLocaleDateString("en-US", sameMonth ? { day: "numeric" } : { month: "short", day: "numeric" });
  return `${s} \u2013 ${e}, ${last.getFullYear()}`;
}
function fmtDayLabel(d: Date): string { return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).toUpperCase(); }
function fmtMonthYear(d: Date): string { return d.toLocaleDateString("en-US", { month: "long", year: "numeric" }); }
function shiftDuration(start: string, end: string): string {
  const hrs = (new Date(end).getTime() - new Date(start).getTime()) / 3600000;
  return hrs % 1 === 0 ? `${hrs}h` : `${hrs.toFixed(1)}h`;
}
function estEarnings(start: string, end: string, rate: number): string {
  const hrs = (new Date(end).getTime() - new Date(start).getTime()) / 3600000;
  return `$${(hrs * rate).toFixed(0)}`;
}

const DOW = ["S","M","T","W","T","F","S"];
const DOW_FULL = ["SUN","MON","TUE","WED","THU","FRI","SAT"];

type Stats = { week_hours: number; week_earnings: number; earnings_incomplete?: boolean; upcoming_shifts: number; needs_ack: number; active_clock: boolean };

export default function Schedule() {
  const router = useRouter();
  const [view, setView] = useState<ViewMode>("week");
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(new Date()));
  const [singleDay, setSingleDay] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; groups: Map<number, ScheduleShift[]>; stats: Stats } | null>(null);
  const [fetching, setFetching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");

  const isWeek = view === "week";
  const { weekAnchor, weekEnd, monthCursor, from, until } = useMemo(() => {
    const weekAnchor = addDays(selectedDay, -selectedDay.getDay());
    const weekEnd = addDays(weekAnchor, 7);
    const monthCursor = new Date(selectedDay.getFullYear(), selectedDay.getMonth(), 1);
    const monthEnd = new Date(selectedDay.getFullYear(), selectedDay.getMonth() + 1, 1);
    return {
      weekAnchor, weekEnd, monthCursor,
      from: (isWeek ? weekAnchor : monthCursor).toISOString(),
      until: (isWeek ? weekEnd : monthEnd).toISOString(),
    };
  }, [selectedDay, isWeek]);
  const rangeKey = `start=${from}&end=${until}`;
  // Never show a previous range under the newly selected date during navigation.
  const current = loaded?.key === rangeKey ? loaded : null;
  const stats = current?.stats;
  const calGrid = useMemo(() => {
    const first = monthCursor;
    const gridStart = addDays(first, -first.getDay());
    const weeks: { date: Date; inMonth: boolean }[][] = [];
    let cursor = gridStart;
    for (let w = 0; w < 6; w++) {
      const week: { date: Date; inMonth: boolean }[] = [];
      for (let i = 0; i < 7; i++) { week.push({ date: cursor, inMonth: cursor.getMonth() === first.getMonth() }); cursor = addDays(cursor, 1); }
      weeks.push(week);
      if (cursor.getMonth() !== first.getMonth() && w >= 3) break;
    }
    return weeks;
  }, [monthCursor]);

  const version = useRef(0);
  const load = useCallback(async () => {
    const request = ++version.current;
    setFetching(true);
    setLoadError("");
    try {
      const [statsData, data] = await Promise.all([
        api(`/schedule/stats?time_zone=${deviceTimeZone()}&sunday=true`),
        readSchedule(rangeKey, { overlap: true }),
      ]);
      if (version.current !== request) return;
      const groups = groupScheduleDays(data.shifts, new Date(from), new Date(until));
      setLoaded({ key: rangeKey, groups, stats: statsData });
    } catch (error) {
      if (version.current === request) setLoadError(errorMessage(error, "Unable to load your schedule."));
    } finally {
      if (version.current === request) {
        setFetching(false);
        setRefreshing(false);
      }
    }
  }, [from, until, rangeKey]);

  useFocusEffect(useCallback(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 30_000);
    return () => {
      version.current++;
      clearInterval(timer);
    };
  }, [load]));

  const onRefresh = () => { setRefreshing(true); void load(); };

  const navigate = (change: (date: Date) => Date) => {
    tap();
    setSingleDay(false);
    setSelectedDay(change);
  };
  const jumpToToday = () => navigate(() => startOfDay(new Date()));
  const changeMonth = (delta: number) => navigate(day => moveMonth(day, delta));
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekAnchor, i));
  const groups = current?.groups ?? new Map<number, ScheduleShift[]>();
  const selectedDayShifts = groups.get(selectedDay.getTime()) ?? [];

  if (loadError) {
    return <SafeAreaView style={styles.safe}><LoadError message={loadError} onRetry={load} /></SafeAreaView>;
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Schedule</Text>
          {fetching && current && <ActivityIndicator size="small" color={light.textTertiary} style={styles.titleSpinner} />}
        </View>
        {/* Stats bar */}
        {stats && (
          <View style={styles.statsCard}>
            <View style={styles.statsRow}>
              <View style={styles.statChip}>
                <Text style={styles.statVal} numberOfLines={1}>{stats.week_hours}h</Text>
                <Text style={styles.statLbl} numberOfLines={1}>this week</Text>
              </View>
              <View style={styles.statDivider} />
              <View style={styles.statChip}>
                <Text style={styles.statVal} numberOfLines={1}>{stats.earnings_incomplete ? "—" : "$" + stats.week_earnings.toFixed(0)}</Text>
                <Text style={styles.statLbl} numberOfLines={1}>{stats.earnings_incomplete ? "rate missing" : "est. pay"}</Text>
              </View>
              <View style={styles.statDivider} />
              <View style={styles.statChip}>
                <Text style={styles.statVal} numberOfLines={1}>{stats.upcoming_shifts}</Text>
                <Text style={styles.statLbl} numberOfLines={1}>upcoming</Text>
              </View>
            </View>
            {stats.needs_ack > 0 && (
              <View style={styles.unreadRow}>
                <Ionicons name="alert-circle" size={13} color={light.amber} />
                <Text style={styles.unreadText} numberOfLines={1}>
                  {stats.needs_ack} unread {stats.needs_ack === 1 ? "shift" : "shifts"} need acknowledgement
                </Text>
              </View>
            )}
          </View>
        )}
        <View style={styles.segmented}>
          {(["week","month","calendar"] as ViewMode[]).map((m) => (
            <Pressable key={m} testID={`range-${m}`} onPress={() => { tap(); setSingleDay(false); setView(m); }} accessibilityRole="tab" accessibilityState={{ selected: view === m }} style={[styles.segBtn, view === m && styles.segActive]}>
              <Text style={[styles.segText, view === m && styles.segTextActive]}>{m === "week" ? "Week" : m === "month" ? "Month" : "Calendar"}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {!current ? (
        <LoadingState title="Loading schedule" detail="Checking your shifts for these dates." />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={light.textSecondary} />}
          showsVerticalScrollIndicator={false}
        >
          {view === "week" && (
            <>
              <View style={styles.rangeRow}>
                <Text style={styles.rangeText}>{fmtWeekRange(weekAnchor, weekEnd)}</Text>
                <View style={styles.navBtns}>
                  <Pressable testID="today-btn" style={styles.todayBtn} onPress={jumpToToday}>
                    <Text style={styles.todayBtnText}>Today</Text>
                  </Pressable>
                  <Pressable testID="week-prev" accessibilityRole="button" accessibilityLabel="Previous week" style={styles.navBtn} onPress={() => navigate(day => addDays(day, -7))}>
                    <Ionicons name="chevron-back" size={18} color={light.text} />
                  </Pressable>
                  <Pressable testID="week-next" accessibilityRole="button" accessibilityLabel="Next week" style={styles.navBtn} onPress={() => navigate(day => addDays(day, 7))}>
                    <Ionicons name="chevron-forward" size={18} color={light.text} />
                  </Pressable>
                </View>
              </View>

              <View style={styles.dayStrip}>
                {weekDays.map((d) => {
                  const isSelected = isSameDay(d, selectedDay);
                  const hasShift = groups.has(d.getTime());
                  const isToday = isSameDay(d, new Date());
                  return (
                    <Pressable key={d.toISOString()} testID={`week-day-${d.getDate()}`} style={styles.dayCell}
                      accessibilityRole="button" accessibilityState={{ selected: isSelected && singleDay }}
                      accessibilityLabel={fmtDayLabel(d) + (hasShift ? ", has shifts" : ", no shifts")}
                      onPress={() => { tap(); setSingleDay(!isSelected || !singleDay); setSelectedDay(d); }}>
                      <Text style={[styles.dayDow, isToday && styles.dayDowToday]}>{DOW_FULL[d.getDay()]}</Text>
                      <View style={[styles.dayNumWrap, isSelected && styles.dayNumWrapActive, !isSelected && isToday && styles.dayNumWrapToday]}>
                        <Text style={[styles.dayNum, isSelected && styles.dayNumActive]}>{d.getDate()}</Text>
                      </View>
                      <View style={[styles.dayDot, hasShift ? styles.dayDotOn : styles.dayDotOff]} />
                    </Pressable>
                  );
                })}
              </View>

              {singleDay && (
                <Pressable accessibilityRole="button" onPress={() => setSingleDay(false)} style={styles.allDays}>
                  <Text style={styles.todayBtnText}>Show full week</Text>
                </Pressable>
              )}
              {singleDay && !selectedDayShifts.length ? (
                <Text style={styles.empty}>No shifts on {fmtDayLabel(selectedDay)}</Text>
              ) : !groups.size ? (
                <Text style={styles.empty}>No shifts this week</Text>
              ) : (
                (singleDay ? [selectedDay] : weekDays).map((d) => {
                  const shifts = groups.get(d.getTime());
                  return shifts ? <DayGroup key={dateKey(d)} day={d} shifts={shifts} router={router} /> : null;
                })
              )}
            </>
          )}

          {view === "month" && (
            <>
              <View style={styles.rangeRow}>
                <Text style={styles.rangeText}>{fmtMonthYear(monthCursor)}</Text>
                <View style={styles.navBtns}>
                  {[-1, 1].map(delta => <Pressable key={delta} style={styles.navBtn}
                    accessibilityLabel={delta < 0 ? "Previous month" : "Next month"}
                    onPress={() => changeMonth(delta)}>
                    <Ionicons name={delta < 0 ? "chevron-back" : "chevron-forward"} size={18} color={light.text} />
                  </Pressable>)}
                </View>
              </View>
              {!groups.size ? (
                <Text style={styles.empty}>No shifts in this range</Text>
              ) : (
                Array.from(groups.entries()).map(([k, shifts]) => (
                  <DayGroup key={k} day={new Date(k)} shifts={shifts} router={router} />
                ))
              )}
            </>
          )}

          {view === "calendar" && (
            <>
              <View style={styles.calCard} testID="calendar-card">
                <View style={styles.calHeaderRow}>
                  <Pressable testID="cal-prev" accessibilityRole="button" accessibilityLabel="Previous month" style={styles.calNavBtn} onPress={() => changeMonth(-1)}>
                    <Ionicons name="chevron-back" size={18} color="#fff" />
                  </Pressable>
                  <Text style={styles.calMonthText}>{fmtMonthYear(monthCursor)}</Text>
                  <Pressable testID="cal-next" accessibilityRole="button" accessibilityLabel="Next month" style={styles.calNavBtn} onPress={() => changeMonth(1)}>
                    <Ionicons name="chevron-forward" size={18} color="#fff" />
                  </Pressable>
                </View>
                <View style={styles.calDowRow}>{DOW.map((d, i) => <Text key={i} style={styles.calDowText}>{d}</Text>)}</View>
                {calGrid.map((week, wi) => (
                  <View key={wi} style={styles.calWeekRow}>
                    {week.map(({ date, inMonth }) => {
                      const today = isSameDay(date, new Date());
                      const selected = isSameDay(date, selectedDay);
                      const hasShift = groups.has(date.getTime());
                      return (
                        <Pressable key={date.toISOString()} testID={`cal-date-${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`} style={styles.calCell}
                          accessibilityRole="button" accessibilityState={{ selected, disabled: !inMonth }}
                          accessibilityLabel={fmtDayLabel(date) + (hasShift && inMonth ? ", has shifts" : "")}
                          onPress={() => { tap(); setSelectedDay(date); }} disabled={!inMonth}>
                          <View style={[styles.calCellCircle, selected && styles.calCellCircleSelected, !selected && today && styles.calCellCircleToday]}>
                            <Text style={[styles.calCellText, !inMonth && styles.calCellTextDim, selected && styles.calCellTextSelected]}>{date.getDate()}</Text>
                          </View>
                          <View style={[styles.calDot, hasShift && inMonth ? styles.calDotOn : styles.calDotOff]} />
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
              </View>

              <Text style={styles.calListLabel}>
                {selectedDay.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }).toUpperCase()}
              </Text>
              <AnimatedDayCard dayKey={dateKey(selectedDay)}>
                {selectedDayShifts.length === 0 ? (
                  <Text style={styles.emptyDark}>No shifts scheduled</Text>
                ) : (
                  selectedDayShifts.map((s, i) => (
                    <ShiftRow key={s.id} day={selectedDay} shift={s} bordered={i < selectedDayShifts.length - 1} dark onPress={() => router.push({ pathname: "/shift/[id]", params: { id: s.id } })} />
                  ))
                )}
              </AnimatedDayCard>
            </>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function DayGroup({ day, shifts, router }: { day: Date; shifts: ScheduleShift[]; router: ReturnType<typeof useRouter> }) {
  return (
    <View style={styles.dayGroup}>
      <Text style={styles.dayGroupLabel}>{fmtDayLabel(day)}</Text>
      <View style={styles.listCard}>
        {shifts.map((s, i) => (
          <ShiftRow key={s.id} day={day} shift={s} bordered={i < shifts.length - 1} onPress={() => router.push({ pathname: "/shift/[id]", params: { id: s.id } })} />
        ))}
      </View>
    </View>
  );
}

function ShiftRow({ day, shift, bordered, onPress, dark }: { day: Date; shift: ScheduleShift; bordered: boolean; onPress: () => void; dark?: boolean }) {
  const continuation = !isSameDay(day, new Date(shift.start));
  const isCompleted = shift.status === "completed";
  const cancelled = shift.status === "cancelled";
  const needsAck = !shift.instructions_acknowledged && shift.status === "scheduled";
  const accentColor = cancelled ? "#DC2626" : isCompleted ? "#22C55E" : needsAck ? "#F59E0B" : "#3B82F6";

  return (
    <Pressable testID={`shift-item-${shift.id}`} accessibilityRole="button" onPress={onPress} style={[styles.shiftRow, bordered && (dark ? styles.rowDividerDark : styles.rowDivider)]}>
      <View style={[styles.shiftAccent, { backgroundColor: accentColor }]} />
      <View style={{ flex: 1, paddingLeft: 10 }}>
        <View style={styles.timeRow}>
          <Text style={[styles.shiftTime, dark && styles.shiftTimeDark]}>
            {continuation ? "Continues from " : ""}{formatShiftRange(shift.start, shift.end, continuation)}
          </Text>
          {!continuation && (
            <View style={[styles.durationBadge, dark && styles.durationBadgeDark]}>
              <Text style={[styles.durationText, dark && styles.durationTextDark]}>
                {shiftDuration(shift.start, shift.end)}
              </Text>
            </View>
          )}
        </View>
        <Text style={[styles.shiftSite, dark && styles.shiftSiteDark]}>{assignmentDetails(shift).name}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
          <Text style={[styles.shiftRole, dark && styles.shiftRoleDark]}>{shift.role}</Text>
          {cancelled ? <Text style={{ color: accentColor }}>Cancelled</Text> : !continuation && isShiftRate(shift.pay_rate) && (
            <Text style={[styles.shiftPay, dark && { color: "rgba(255,255,255,0.4)" }]}>
              · {estEarnings(shift.start, shift.end, shift.pay_rate)} est.
            </Text>
          )}
        </View>
      </View>
      <View style={[styles.statusDot, { backgroundColor: accentColor + "28" }]}>
        <Ionicons
          name={cancelled ? "close" : needsAck ? "alert" : "checkmark"}
          size={14}
          color={accentColor}
        />
      </View>
    </Pressable>
  );
}

function AnimatedDayCard({ dayKey, children }: { dayKey: string; children: React.ReactNode }) {
  const [anim] = useState(() => new Animated.Value(0));
  useEffect(() => {
    anim.setValue(0);
    Animated.spring(anim, { toValue: 1, useNativeDriver: false, friction: 9, tension: 90 }).start();
  }, [anim, dayKey]);
  const backgroundColor = anim.interpolate({ inputRange: [0, 1], outputRange: ["#2C2C2E", light.black] });
  const scale = anim.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] });
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  return (
    <Animated.View style={[styles.calListCard, { backgroundColor, opacity: anim, transform: [{ scale }, { translateY }] }]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: light.bg },
  header: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14 },
  titleRow: { flexDirection: "row", alignItems: "center", marginBottom: 10 },
  title: { color: light.text, fontSize: 32, fontWeight: "800", letterSpacing: -0.5 },
  titleSpinner: { marginLeft: 10 },

  statsCard: { backgroundColor: light.card, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 14, borderWidth: 1, borderColor: light.cardBorder },
  statsRow: { flexDirection: "row", alignItems: "center" },
  statChip: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 },
  statVal: { color: light.text, fontSize: 14, fontWeight: "700", flexShrink: 1 },
  statLbl: { color: light.textTertiary, fontSize: 11, flexShrink: 1 },
  statDivider: { width: 1, height: 16, backgroundColor: light.cardBorder, marginHorizontal: 10 },
  unreadRow: {
    flexDirection: "row", alignItems: "center", gap: 5,
    marginTop: 10, paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: light.cardBorder,
  },
  unreadText: { color: light.amber, fontSize: 12, fontWeight: "600", flexShrink: 1 },

  segmented: { flexDirection: "row", backgroundColor: light.chip, borderRadius: 999, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 9, alignItems: "center", borderRadius: 999 },
  segActive: { backgroundColor: "#fff", shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  segText: { color: light.textSecondary, fontSize: 13, fontWeight: "600" },
  segTextActive: { color: light.text },

  rangeRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 4, marginBottom: 16 },
  rangeText: { color: light.textSecondary, fontSize: 14, fontWeight: "500" },
  navBtns: { flexDirection: "row", gap: 6, alignItems: "center" },
  todayBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: light.chip },
  todayBtnText: { color: light.text, fontSize: 12, fontWeight: "600" },
  navBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: light.cardBorder, alignItems: "center", justifyContent: "center", backgroundColor: "#fff" },

  dayStrip: { flexDirection: "row", justifyContent: "space-between", marginBottom: 22 },
  dayCell: { alignItems: "center", gap: 8, width: 36 },
  dayDow: { color: light.textTertiary, fontSize: 10, fontWeight: "600", letterSpacing: 0.3 },
  dayDowToday: { color: light.text },
  dayNumWrap: { width: 34, height: 34, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  dayNumWrapActive: { backgroundColor: light.black },
  dayNumWrapToday: { borderWidth: 1.5, borderColor: light.text },
  dayNum: { color: light.text, fontSize: 15, fontWeight: "700" },
  dayNumActive: { color: "#fff" },
  dayDot: { width: 5, height: 5, borderRadius: 2.5 },
  dayDotOn: { backgroundColor: "#3B82F6" },
  dayDotOff: { backgroundColor: "transparent" },

  dayGroup: { marginBottom: 22 },
  dayGroupLabel: { color: light.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.6, marginBottom: 8 },
  listCard: { backgroundColor: light.card, borderRadius: 16, borderWidth: 1, borderColor: light.cardBorder, overflow: "hidden" },

  shiftRow: { flexDirection: "row", alignItems: "center", padding: 14, paddingLeft: 0 },
  shiftAccent: { width: 3, alignSelf: "stretch", borderRadius: 2, marginRight: 0 },
  rowDivider: { borderBottomWidth: 1, borderBottomColor: light.cardBorder },
  rowDividerDark: { borderBottomWidth: 1, borderBottomColor: "rgba(255,255,255,0.1)" },
  allDays: { alignSelf: "flex-start", padding: 10, marginBottom: 12, borderRadius: 8, backgroundColor: light.chip },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  shiftTime: { flexShrink: 1, lineHeight: 18, color: light.textSecondary, fontSize: 12.5, fontWeight: "500" },
  shiftTimeDark: { color: "rgba(255,255,255,0.55)" },
  shiftSite: { color: light.text, fontSize: 15.5, fontWeight: "700", marginTop: 2 },
  shiftSiteDark: { color: "#fff" },
  shiftRole: { color: light.textSecondary, fontSize: 12.5, marginTop: 1 },
  shiftRoleDark: { color: "rgba(255,255,255,0.45)" },
  shiftPay: { color: light.textTertiary, fontSize: 12, marginTop: 1 },
  durationBadge: { backgroundColor: light.chip, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  durationBadgeDark: { backgroundColor: "rgba(255,255,255,0.12)" },
  durationText: { color: light.textSecondary, fontSize: 11, fontWeight: "600" },
  durationTextDark: { color: "rgba(255,255,255,0.5)" },
  statusDot: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", marginLeft: 8, marginRight: 4 },

  empty: { color: light.textSecondary, textAlign: "center", marginTop: 60, fontSize: 15 },
  emptyDark: { color: "rgba(255,255,255,0.5)", textAlign: "center", paddingVertical: 28, fontSize: 14 },

  calCard: { backgroundColor: light.black, borderRadius: 20, padding: 16, marginTop: 6 },
  calHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 14 },
  calNavBtn: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.1)" },
  calMonthText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  calDowRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 8 },
  calDowText: { color: "rgba(255,255,255,0.4)", fontSize: 12, fontWeight: "600", width: 36, textAlign: "center" },
  calWeekRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 4 },
  calCell: { width: 36, alignItems: "center", gap: 3, paddingVertical: 3 },
  calCellCircle: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  calCellCircleSelected: { backgroundColor: "#fff" },
  calCellCircleToday: { borderWidth: 1, borderColor: "rgba(255,255,255,0.5)" },
  calCellText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  calCellTextDim: { color: "rgba(255,255,255,0.25)" },
  calCellTextSelected: { color: light.black },
  calDot: { width: 4, height: 4, borderRadius: 2 },
  calDotOn: { backgroundColor: "#3B82F6" },
  calDotOff: { backgroundColor: "transparent" },
  calListLabel: { color: light.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.6, marginTop: 20, marginBottom: 8 },
  calListCard: { borderRadius: 16, overflow: "hidden" },
});
