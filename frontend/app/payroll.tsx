import { LoadingState } from "@/src/components/LoadingState";
import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { getProtectedFileUrl } from "@/src/api/client";
import { readPayHistory, readPayStub, type PayPeriod, type PayStub } from "@/src/api/payroll";
import { errorMessage } from "@/src/components/LoadError";
import { light } from "@/src/theme/light";
import { formatCurrency } from "@/src/utils/format";
import { payDate, payDeductions } from "@/src/utils/payroll";
import { openPayStub } from "@/src/utils/pay-stub";

const statuses = {
  submitted: "Submitted", under_review: "Under review", approved: "Approved", released: "Released", paid: "Paid",
};

function hours(row: PayPeriod) {
  return (row.hours_regular + (row.hours_overtime ?? 0)).toFixed(2) + "h";
}

function dates(row: PayPeriod) {
  return payDate(row.period_start) + " – " + payDate(row.period_end);
}

function Status({ row }: { row: PayPeriod }) {
  const issued = row.status === "released" || row.status === "paid";
  return <Text style={[s.status, issued && s.issued]}>{statuses[row.status]}</Text>;
}

function Line({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={s.line}>
      <Text style={[s.detail, s.grow, bold && s.bold]}>{label}</Text>
      <Text style={[s.value, bold && s.bold]}>{value}</Text>
    </View>
  );
}

function Statement({ row }: { row: PayStub }) {
  const adjustments = payDeductions(row);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const rate = row.hourly_rate;
  const overtime = row.hours_overtime ?? 0;
  const multiplier = row.overtime_multiplier ?? 1.5;
  const regularPay = row.regular_pay ?? (rate != null ? row.hours_regular * rate : null);
  const overtimePay = row.overtime_pay ?? (rate != null ? overtime * rate * multiplier : null);
  const issued = row.status === "released" || row.status === "paid";

  async function download() {
    if (busy || !row.pay_stub_url) return;
    setBusy(true);
    setFailure(false);
    try {
      await openPayStub(await getProtectedFileUrl(row.pay_stub_url));
    } catch {
      setFailure(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView testID="pay-stub-detail" contentContainerStyle={s.body}>
      <View style={s.row}>
        <Text style={[s.subtitle, s.grow]}>{row.company_name || dates(row)}</Text>
        <Status row={row} />
      </View>
      {row.company_name && <Text style={s.detail}>{dates(row)}</Text>}
      {!!row.employee_number && <Text style={s.detail}>Employee #{row.employee_number}</Text>}
      <Text style={s.detail}>Pay date · {payDate(row.pay_date, true)}</Text>
      {!issued && <Text style={s.notice}>Preview only. Your PDF will be available after release.</Text>}
      <Text style={s.section}>Earnings</Text>
      <View style={s.panel}>
        <Line label={"Regular · " + row.hours_regular.toFixed(2) + "h" + (rate == null ? "" : " at " + formatCurrency(rate) + "/h")}
          value={regularPay == null ? "Unavailable" : formatCurrency(regularPay)} />
        {overtime > 0 && <Line label={"Overtime · " + overtime.toFixed(2) + "h at " + multiplier + "×"}
          value={overtimePay == null ? "Unavailable" : formatCurrency(overtimePay)} />}
        <Line label="Gross pay" value={formatCurrency(row.gross)} bold />
      </View>
      <Text style={s.section}>Deductions</Text>
      <View style={s.panel}>
        {adjustments.length === 0 ? <Line label="No deductions" value={formatCurrency(0)} /> :
          adjustments.map((item, i) => <Line key={i} label={item.label} value={"−" + formatCurrency(item.amount)} />)}
        <Line label="Net pay" value={formatCurrency(row.net)} bold />
      </View>
      {issued && row.pay_stub_url && (
        <Pressable accessibilityRole="button" testID="view-pdf-btn" disabled={busy} style={s.button} onPress={download}>
          {busy ? <ActivityIndicator color="#fff" /> : <Ionicons name="document-text-outline" color="#fff" size={18} />}
          <Text style={s.buttonLabel}>{busy ? "Preparing PDF…" : Platform.OS === "web" ? "Download PDF" : "Open PDF"}</Text>
        </Pressable>
      )}
      {failure && <Text accessibilityRole="alert" style={s.error}>Couldn’t open the PDF. Check your connection and try again.</Text>}
      {!!row.line_items?.length && <>
        <Text style={s.section}>Time entries · {hours(row)}</Text>
        <View style={s.panel}>{row.line_items.map((item, i) => (
          <Line key={i} label={payDate(item.date)} value={item.hours.toFixed(2) + "h"} />
        ))}</View>
      </>}
    </ScrollView>
  );
}

export default function Payroll() {
  const router = useRouter();
  const { periodId } = useLocalSearchParams<{ periodId?: string }>();
  const [periods, setPeriods] = useState<PayPeriod[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [stub, setStub] = useState<PayStub>();
  const [selected, setSelected] = useState("");
  const [stubError, setStubError] = useState("");
  const request = useRef(0);
  const detail = useRef(0);
  const dismissed = useRef<string | undefined>(undefined);

  const load = useCallback(async (before?: string) => {
    const version = ++request.current;
    setError("");
    setLoading(!before);
    setLoadingMore(!!before);
    if (!before) {
      setPeriods([]);
      setCursor(null);
    }
    try {
      const result = await readPayHistory(before);
      if (version !== request.current) return;
      setPeriods(previous => {
        if (!before) return result.periods;
        const ids = new Set(previous.map(p => p.id));
        return [...previous, ...result.periods.filter(p => !ids.has(p.id))];
      });
      setCursor(result.next_cursor);
    } catch (err) {
      if (version === request.current) setError(errorMessage(err, "Unable to load payroll."));
    } finally {
      if (version === request.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  const open = useCallback(async (id: string) => {
    const version = ++detail.current;
    setSelected(id);
    setStub(undefined);
    setStubError("");
    try {
      const record = await readPayStub(id);
      if (version === detail.current) setStub(record);
    } catch (err) {
      if (version === detail.current) setStubError(errorMessage(err, "Unable to load this period."));
    }
  }, []);

  const close = () => {
    detail.current++;
    dismissed.current = periodId;
    setSelected("");
    setStub(undefined);
  };

  useFocusEffect(useCallback(() => {
    void load();
    if (periodId && dismissed.current !== periodId) void open(periodId);
    return () => {
      request.current++;
      detail.current++;
      setSelected("");
      setStub(undefined);
    };
  }, [load, open, periodId]));

  const current = periods[0];
  const issued = stub?.status === "released" || stub?.status === "paid";
  return (
    <SafeAreaView style={s.screen}>
      <View style={s.header}>
        <Pressable testID="back-btn" accessibilityRole="button" accessibilityLabel="Back" style={s.icon}
          onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/profile")}>
          <Ionicons name="chevron-back" size={24} color={light.text} />
        </Pressable>
        <Text accessibilityRole="header" style={s.title}>Payroll</Text>
        <Pressable onPress={() => load()} accessibilityRole="button" accessibilityLabel="Refresh payroll" style={s.icon}>
          <Ionicons name="refresh" size={21} color={light.text} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={s.body}>
        {loading ? <LoadingState title="Loading payroll" detail="Getting your pay periods." /> : current ? <>
          <Pressable testID="current-period" accessibilityRole="button" style={s.summary} onPress={() => open(current.id)}>
            <View style={s.row}>
              <Text style={s.pale}>Latest net pay</Text>
              <Status row={current} />
            </View>
            <Text style={s.amount}>{formatCurrency(current.net)}</Text>
            <Text style={s.pale}>Pay date · {payDate(current.pay_date, true)}</Text>
            <View style={s.rule} />
            <View style={s.row}>
              <View style={s.grow}>
                <Text style={s.white}>{hours(current)} · {formatCurrency(current.gross)} gross</Text>
                <Text style={s.pale}>{dates(current)}</Text>
              </View>
              <Ionicons name="chevron-forward" color="#fff" size={21} />
            </View>
          </Pressable>
          <Text style={s.section}>Pay history</Text>
          <View style={s.panel}>
            {periods.map(p => (
              <Pressable key={p.id} testID={"period-" + p.id} accessibilityRole="button" style={s.line}
                onPress={() => open(p.id)}>
                <View style={s.grow}>
                  <Text style={s.bold}>{dates(p)}</Text>
                  <Text style={s.detail}>{hours(p)} · {formatCurrency(p.net)} net</Text>
                </View>
                <Status row={p} />
                <Ionicons name="chevron-forward" color={light.textSecondary} size={16} />
              </Pressable>
            ))}
          </View>
          {cursor && !error && <Pressable accessibilityRole="button" disabled={loadingMore} style={s.more}
            onPress={() => load(cursor)}>
            <Text style={s.bold}>{loadingMore ? "Loading…" : "Show older periods"}</Text>
          </Pressable>}
        </> : !error && <View style={s.empty}>
          <Ionicons name="receipt-outline" color={light.textSecondary} size={36} />
          <Text style={s.subtitle}>No pay periods yet</Text>
          <Text style={s.detail}>Your pay history will appear here when a manager submits your first entry.</Text>
        </View>}
        {!!error && <Pressable accessibilityRole="button" style={s.more} onPress={() => load(cursor ?? undefined)}>
          <Text accessibilityRole="alert" style={s.error}>{error}</Text><Text style={s.bold}>Try again</Text>
        </Pressable>}
      </ScrollView>
      {/* On web, the slide defers the dialog role and focus trap until the animation ends. */}
      <Modal visible={!!selected} onRequestClose={close} animationType={Platform.OS === "web" ? "none" : "slide"}
        accessibilityLabel="Pay details" presentationStyle="pageSheet">
        <SafeAreaView style={s.screen}>
          <View style={s.header}>
            <Text accessibilityRole="header" style={s.title}>{!stub ? "Pay details" : issued ? "Pay stub" : "Pay preview"}</Text>
            <Pressable style={s.icon} accessibilityRole="button" accessibilityLabel="Close pay details" onPress={close}>
              <Ionicons name="close" size={25} color={light.text} />
            </Pressable>
          </View>
          {stub ? <Statement row={stub} /> : stubError ?
            <Pressable accessibilityRole="button" style={s.more} onPress={() => open(selected)}>
              <Text accessibilityRole="alert" style={s.error}>{stubError}</Text><Text style={s.bold}>Try again</Text>
            </Pressable> : <LoadingState title="Loading statement" detail="Retrieving pay details." compact />}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f6f7f9" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14,
    minHeight: 60, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#dddee3", backgroundColor: light.bg },
  title: { fontSize: 20, fontWeight: "700", letterSpacing: -0.6, color: light.text },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  body: { width: "100%", alignSelf: "center", maxWidth: 620, padding: 16, paddingBottom: 48, gap: 8 },
  spinner: { marginTop: 44 },
  empty: { alignItems: "center", gap: 12, padding: 28 },
  section: { color: light.text, fontSize: 17, fontWeight: "600", marginTop: 18, marginBottom: 4 },
  subtitle: { color: light.text, fontSize: 19, fontWeight: "700", letterSpacing: -0.4 },
  summary: { padding: 20, gap: 6, borderRadius: 22, backgroundColor: "#18181b" },
  amount: { color: "#fff", fontWeight: "600", fontSize: 36, letterSpacing: -1, fontVariant: ["tabular-nums"] },
  white: { color: "#fff", fontSize: 15, fontWeight: "600" },
  pale: { color: "#dedee4", fontSize: 14, lineHeight: 21 },
  rule: { backgroundColor: "#424248", height: 1, marginVertical: 10 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  panel: { backgroundColor: light.card, borderRadius: 16, borderColor: "#e2e3e7", borderWidth: 1, paddingHorizontal: 14 },
  line: { flexDirection: "row", gap: 8, alignItems: "center", paddingVertical: 15, borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: light.cardBorder },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600", fontSize: 14, lineHeight: 21, color: light.text },
  detail: { fontSize: 14, lineHeight: 21, color: light.textSecondary },
  value: { fontSize: 14, fontVariant: ["tabular-nums"], color: light.text },
  status: { alignSelf: "center", borderRadius: 20, overflow: "hidden", fontWeight: "600", backgroundColor: "#eeeef1",
    paddingHorizontal: 9, paddingVertical: 5, color: "#464650", fontSize: 12 },
  issued: { backgroundColor: "#dff7eb", color: "#146642" },
  notice: { fontSize: 14, color: "#474550", lineHeight: 21, marginTop: 6 },
  error: { fontSize: 14, color: "#a51d2c", lineHeight: 21 },
  button: { flexDirection: "row", gap: 8, justifyContent: "center", alignItems: "center", backgroundColor: light.black,
    borderRadius: 14, minHeight: 50, marginTop: 10 },
  buttonLabel: { color: "#fff", fontWeight: "600", fontSize: 15 },
  more: { padding: 14, alignItems: "center", gap: 8, minHeight: 44 },
});
