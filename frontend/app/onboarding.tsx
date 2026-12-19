import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, TextInput,
  Modal, KeyboardAvoidingView, Platform, Switch, Image,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { api, apiUpload } from "@/src/api/client";
import FlightPathToc from "@/src/components/ui/flight-path-toc";
import { Button } from "@/src/ui";
import { errorMessage, LoadError } from "@/src/components/LoadError";

const W = {
  bg: "#FFFFFF",
  card: "#F2F2F7",
  border: "#E5E5EA",
  text: "#000000",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  accent: "#0A84FF",
  verified: "#30D158",
  danger: "#E13B3B",
};

const STEPS = [
  { key: "documents_uploaded", label: "Upload ID Documents" },
  { key: "sin_submitted", label: "Submit SIN" },
  { key: "direct_deposit_submitted", label: "Direct Deposit Info" },
  { key: "emergency_contact_added", label: "Emergency Contact" },
  { key: "agreements_signed", label: "Sign Employment Agreements" },
];

const DOC_TYPES = [
  { id: "security_licence", label: "Security Licence" },
  { id: "driver_licence", label: "Driver's Licence" },
  { id: "first_aid", label: "First Aid Certificate" },
  { id: "cpr", label: "CPR Certificate" },
  { id: "whmis", label: "WHMIS" },
  { id: "smart_serve", label: "Smart Serve" },
  { id: "photo_id", label: "Government Photo ID" },
];

const AGREEMENTS = [
  ["employment", "Employment agreement"],
  ["confidentiality", "Confidentiality agreement"],
  ["safety", "Workplace safety policy"],
] as const;

type AgreementCopy = {
  name: string;
  legacy: boolean;
  version: null | {
    revision: number;
    digest: string;
    company: string;
    terms: Record<typeof AGREEMENTS[number][0], string>;
  };
  receipt: null | { signed_at: string; signed_by: string };
};

function AgreementReview({ saving, setSaving, onSaved }: {
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onSaved: (progress: unknown) => void;
}) {
  const [copy, setCopy] = useState<AgreementCopy | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  useEffect(() => {
    let active = true;
    api<AgreementCopy>("/onboarding/agreements").then(result => {
      if (active) setCopy(result);
    }).catch(reason => {
      if (active) setError(errorMessage(reason, "Unable to load your agreements."));
    });
    return () => { active = false; };
  }, [attempt]);

  const reload = () => {
    setError("");
    setCopy(null);
    setName("");
    setAgreed(false);
    setAttempt(value => value + 1);
  };
  if (!copy) return error ? <LoadError message={error} onRetry={reload} /> : <ActivityIndicator />;
  const { version, receipt } = copy;
  const sign = async () => {
    if (!version || receipt || saving || !agreed || !name.trim()) return;
    setSaving(true);
    setError("");
    try {
      const progress = await api("/onboarding/agreements", { method: "POST", body: {
        signed: true, name: name.trim(), revision: version.revision, digest: version.digest,
      } });
      onSaved(progress);
    } catch (reason) {
      setAgreed(false);
      if (reason instanceof Error && "status" in reason && reason.status === 409) setCopy(null);
      setError(errorMessage(reason, "Unable to confirm signing. Reopen this step to check your receipt."));
    } finally {
      setSaving(false);
    }
  };
  return <View>
    {copy.legacy && <Text style={styles.agreementText}>Your previous acknowledgement has no recorded version.</Text>}
    {!version ? <>
      <Text style={styles.label}>No agreements are currently published. Contact your manager.</Text>
      <Button label="Check again" onPress={reload} />
    </> : <>
      <Text style={styles.label}>{version.company} · Version {version.revision}</Text>
      {receipt && <Text selectable style={styles.agreementText}>
        Signed by {receipt.signed_by} on {new Date(receipt.signed_at).toLocaleString()}
      </Text>}
      {AGREEMENTS.map(([key, title]) => <View key={key} style={styles.agreementBox}>
        <Text accessibilityRole="header" style={styles.label}>{title}</Text>
        <Text selectable style={styles.agreementText}>{version.terms[key]}</Text>
      </View>)}
      {receipt ? <Text selectable style={styles.agreementText}>Document fingerprint · {version.digest}</Text> : <>
        <Text style={styles.label}>Type your full name as shown on your account</Text>
        <Text style={styles.agreementText}>{copy.name}</Text>
        <TextInput accessibilityLabel="Full name for signature" autoCapitalize="words" editable={!saving}
          style={styles.input} value={name} maxLength={200} onChangeText={setName} />
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>I have read and agree to all three documents in version {version.revision}.</Text>
          <Switch accessibilityLabel="Agree to all three documents" value={agreed} onValueChange={setAgreed}
            disabled={saving} trackColor={{ false: W.border, true: W.accent }} thumbColor="#FFFFFF" />
        </View>
        {!!error && <Text accessibilityRole="alert" style={{ color: W.danger, marginBottom: 12 }}>{error}</Text>}
        <Button label={saving ? "Saving…" : "Sign agreements"} onPress={sign}
          disabled={saving || !agreed || !name.trim()} />
      </>}
    </>}
  </View>;
}

export default function Onboarding() {
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [activeStep, setActiveStep] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [loadError, setLoadError] = useState("");

  // Document form
  const [docType, setDocType] = useState("security_licence");
  const [docName, setDocName] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [docExpiry, setDocExpiry] = useState("");
  const [docPhoto, setDocPhoto] = useState<{ uri: string; name: string; type: string } | null>(null);
  const [uploading, setUploading] = useState(false);

  // SIN form
  const [sin, setSin] = useState("");

  // Direct deposit form
  const [ddInstitution, setDdInstitution] = useState("");
  const [ddTransit, setDdTransit] = useState("");
  const [ddAccount, setDdAccount] = useState("");

  // Emergency contact form
  const [ecName, setEcName] = useState("");
  const [ecPhone, setEcPhone] = useState("");
  const [ecRelation, setEcRelation] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const d = await api("/onboarding/status");
      setData(d);
    } catch (error) {
      setLoadError(errorMessage(error, "Unable to load onboarding progress."));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const resetForms = () => {
    setFormError("");
    setDocType("security_licence");
    setDocName("");
    setDocNumber("");
    setDocExpiry("");
    setDocPhoto(null);
    setSin("");
    setDdInstitution("");
    setDdTransit("");
    setDdAccount("");
    setEcName("");
    setEcPhone("");
    setEcRelation("");
    setSubmitting(false);
    setUploading(false);
  };

  const openStep = (key: string) => {
    if ((data?.status?.[key] && key !== "agreements_signed") || submitting || uploading) return;
    resetForms();
    setActiveStep(key);
  };

  const closeStep = () => {
    setActiveStep(null);
    resetForms();
  };

  const submitStep = async (apiPath: string, body: any) => {
    setFormError("");
    setSubmitting(true);
    try {
      const d = await api(apiPath, { method: "POST", body });
      setData(d);
      closeStep();
    } catch (e) {
      setFormError(errorMessage(e, "Could not save. Try again."));
    }
    setSubmitting(false);
  };

  const pickDocumentPhoto = async (fromCamera: boolean) => {
    setFormError("");
    try {
      const permission = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setFormError(fromCamera ? "Allow camera access to take a photo." : "Allow photo access to select a document.");
        return;
      }
      const pick = fromCamera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
      const result = await pick({ mediaTypes: ["images"], quality: 0.5 });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      setDocPhoto({ uri: asset.uri, name: asset.fileName || "document.jpg", type: asset.mimeType || "image/jpeg" });
    } catch {
      setFormError("Could not open the photo picker. Check device permissions and try again.");
    }
  };

  const uploadDocument = async (): Promise<string | undefined> => {
    if (!docPhoto) return undefined;
    setFormError("");
    setUploading(true);
    try {
      const uploaded = await apiUpload<{ url: string; name: string; content_type: string; size: number; kind: string }>(
        "/uploads",
        docPhoto
      );
      return uploaded.url;
    } catch (e) {
      setFormError(errorMessage(e, "Could not upload photo."));
      return undefined;
    } finally {
      setUploading(false);
    }
  };

  const submitDocument = async () => {
    if (!docName.trim() || !docNumber.trim() || !docExpiry.trim()) {
      setFormError("Please fill in document name, number and expiry date.");
      return;
    }
    const expiry = docExpiry.trim();
    const parsed = new Date(expiry + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== expiry) {
      setFormError("Enter a valid expiry date in YYYY-MM-DD format.");
      return;
    }
    let attachmentUrl: string | undefined;
    if (docPhoto) {
      attachmentUrl = await uploadDocument();
      if (!attachmentUrl) return;
    }
    await submitStep("/onboarding/documents", {
      type: docType,
      name: docName.trim(),
      number: docNumber.trim(),
      expiry: docExpiry.trim(),
      attachment_url: attachmentUrl || undefined,
    });
  };

  const submitSIN = async () => {
    const clean = sin.replace(/[ -]/g, "");
    if (!/^\d{9}$/.test(clean)) {
      setFormError("Enter a 9-digit SIN.");
      return;
    }
    await submitStep("/onboarding/sin", { sin: clean });
  };

  const submitDirectDeposit = async () => {
    if (!/^\d{3}$/.test(ddInstitution.trim()) || !/^\d{5}$/.test(ddTransit.trim()) || !/^\d{1,20}$/.test(ddAccount.trim())) {
      setFormError("Enter a 3-digit institution number, a 5-digit transit number and an account number of up to 20 digits.");
      return;
    }
    await submitStep("/onboarding/direct-deposit", {
      institution: ddInstitution.trim(),
      transit: ddTransit.trim(),
      account: ddAccount.trim(),
    });
  };

  const submitEmergencyContact = async () => {
    if (!ecName.trim() || !ecPhone.trim() || !ecRelation.trim()) {
      setFormError("Please fill in all emergency contact fields.");
      return;
    }
    await submitStep("/onboarding/emergency-contact", {
      name: ecName.trim(),
      phone: ecPhone.trim(),
      relation: ecRelation.trim(),
    });
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safe}>
        <ActivityIndicator color={W.textSecondary} style={{ marginTop: 40 }} />
      </SafeAreaView>
    );
  }

  if (loadError) {
    return <SafeAreaView style={styles.safe}><LoadError message={loadError} onRetry={load} /></SafeAreaView>;
  }

  const status = data?.status || {};
  const pct = data?.percent || 0;
  const complete = pct === 100;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" onPress={() => router.back()} hitSlop={12} style={{ paddingRight: 12 }}>
          <Ionicons name="chevron-back" size={26} color={W.text} />
        </Pressable>
        <Text style={styles.title}>Onboarding</Text>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <View style={styles.progressWrap}>
          <View style={styles.progressHeader}>
            <Text style={styles.percent}>{pct}%</Text>
            <Text style={styles.steps}>{data?.completed} of {data?.total} steps</Text>
          </View>
          <View style={styles.progressBar}>
            <View style={[styles.progressFill, { width: `${pct}%` as any }]} />
          </View>
          {complete && (
            <View style={styles.completeBanner}>
              <Ionicons name="checkmark-circle" size={18} color={W.verified} />
              <Text style={styles.completeText}>All onboarding steps submitted.</Text>
            </View>
          )}
        </View>

        <FlightPathToc steps={STEPS} status={status} activeStep={activeStep} onSelect={openStep} />
        {status.agreements_signed && <Button label="Review agreements and receipt"
          onPress={() => openStep("agreements_signed")} />}
      </ScrollView>

      <Modal visible={!!activeStep} animationType="slide" transparent onRequestClose={() => { if (!submitting && !uploading) closeStep(); }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <SafeAreaView style={styles.modalSafe} edges={["top"]}>
            <View style={styles.modalHeader}>
              <Pressable disabled={submitting || uploading} onPress={closeStep} hitSlop={12} style={styles.modalClose}>
                <Ionicons name="close" size={26} color={W.text} />
              </Pressable>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {STEPS.find((s) => s.key === activeStep)?.label}
              </Text>
              <View style={styles.modalClose} />
            </View>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
              {!!formError && <Text accessibilityRole="alert" style={{ color: W.danger, marginVertical: 12 }}>{formError}</Text>}
              {activeStep === "documents_uploaded" && (
                <View>
                  <Text style={styles.label}>Document type</Text>
                  <View style={styles.optionRow}>
                    {DOC_TYPES.map((t) => (
                      <Pressable
                        key={t.id}
                        onPress={() => setDocType(t.id)}
                        style={[styles.optionPill, docType === t.id && styles.optionPillActive]}
                      >
                        <Text style={[styles.optionPillText, docType === t.id && styles.optionPillTextActive]}>{t.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <Text style={styles.label}>Document name</Text>
                  <TextInput style={styles.input} value={docName} onChangeText={setDocName} placeholder="e.g. Ontario Security Licence" placeholderTextColor={W.textTertiary} />
                  <Text style={styles.label}>Number</Text>
                  <TextInput style={styles.input} value={docNumber} onChangeText={setDocNumber} placeholder="Licence or certificate number" placeholderTextColor={W.textTertiary} />
                  <Text style={styles.label}>Expiry date (YYYY-MM-DD)</Text>
                  <TextInput style={styles.input} value={docExpiry} onChangeText={setDocExpiry} placeholder="2027-12-31" placeholderTextColor={W.textTertiary} />

                  <Text style={styles.label}>Photo / scan</Text>
                  {docPhoto ? (
                    <View style={styles.photoPreview}>
                      <Image source={{ uri: docPhoto.uri }} style={styles.photoThumb} />
                      <Pressable onPress={() => setDocPhoto(null)} style={styles.removePhoto}>
                        <Ionicons name="close-circle" size={22} color={W.danger} />
                      </Pressable>
                    </View>
                  ) : (
                    <View style={styles.photoActions}>
                      <Pressable onPress={() => pickDocumentPhoto(false)} style={styles.photoBtn}>
                        <Ionicons name="image-outline" size={18} color={W.text} />
                        <Text style={styles.photoBtnText}>Gallery</Text>
                      </Pressable>
                      <Pressable onPress={() => pickDocumentPhoto(true)} style={styles.photoBtn}>
                        <Ionicons name="camera-outline" size={18} color={W.text} />
                        <Text style={styles.photoBtnText}>Camera</Text>
                      </Pressable>
                    </View>
                  )}
                  {uploading && <ActivityIndicator color={W.accent} style={{ marginVertical: 16 }} />}
                  <Button label={submitting ? "Saving…" : "Submit Document"} onPress={submitDocument} disabled={submitting || uploading} />
                </View>
              )}

              {activeStep === "sin_submitted" && (
                <View>
                  <Text style={styles.label}>Social Insurance Number</Text>
                  <TextInput
                    style={styles.input}
                    value={sin}
                    onChangeText={setSin}
                    placeholder="000 000 000"
                    placeholderTextColor={W.textTertiary}
                    keyboardType="number-pad"
                    maxLength={11}
                  />
                  <Text style={styles.hint}>Your SIN is stored securely and only used for payroll.</Text>
                  <Button label={submitting ? "Saving…" : "Submit SIN"} onPress={submitSIN} disabled={submitting} />
                </View>
              )}

              {activeStep === "direct_deposit_submitted" && (
                <View>
                  <Text style={styles.label}>Institution number</Text>
                  <TextInput style={styles.input} value={ddInstitution} onChangeText={setDdInstitution} placeholder="e.g. 001" placeholderTextColor={W.textTertiary} keyboardType="number-pad" maxLength={3} />
                  <Text style={styles.label}>Transit number</Text>
                  <TextInput style={styles.input} value={ddTransit} onChangeText={setDdTransit} placeholder="e.g. 12345" placeholderTextColor={W.textTertiary} keyboardType="number-pad" maxLength={5} />
                  <Text style={styles.label}>Account number</Text>
                  <TextInput style={styles.input} value={ddAccount} onChangeText={setDdAccount} placeholder="Your account number" placeholderTextColor={W.textTertiary} keyboardType="number-pad" />
                  <Button label={submitting ? "Saving…" : "Save Direct Deposit"} onPress={submitDirectDeposit} disabled={submitting} />
                </View>
              )}

              {activeStep === "emergency_contact_added" && (
                <View>
                  <Text style={styles.label}>Full name</Text>
                  <TextInput style={styles.input} value={ecName} onChangeText={setEcName} placeholder="Contact name" placeholderTextColor={W.textTertiary} />
                  <Text style={styles.label}>Phone</Text>
                  <TextInput style={styles.input} value={ecPhone} onChangeText={setEcPhone} placeholder="+1 416 555 0123" placeholderTextColor={W.textTertiary} keyboardType="phone-pad" />
                  <Text style={styles.label}>Relationship</Text>
                  <TextInput style={styles.input} value={ecRelation} onChangeText={setEcRelation} placeholder="Spouse, parent, sibling…" placeholderTextColor={W.textTertiary} />
                  <Button label={submitting ? "Saving…" : "Save Emergency Contact"} onPress={submitEmergencyContact} disabled={submitting} />
                </View>
              )}

              {activeStep === "agreements_signed" && <AgreementReview saving={submitting}
                setSaving={setSubmitting} onSaved={progress => { setData(progress); closeStep(); }} />}
            </ScrollView>
          </SafeAreaView>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: W.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  title: { color: W.text, fontSize: 20, fontWeight: "600" },
  progressWrap: { paddingVertical: 20 },
  progressHeader: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 12 },
  percent: { color: W.text, fontSize: 40, fontWeight: "700", letterSpacing: -1 },
  steps: { color: W.textSecondary, fontSize: 14 },
  progressBar: { height: 4, backgroundColor: W.card, borderRadius: 2, overflow: "hidden" },
  progressFill: { height: "100%", backgroundColor: W.text },
  completeBanner: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 16, backgroundColor: "rgba(48,209,88,0.10)", borderRadius: 10, padding: 12 },
  completeText: { color: W.verified, fontSize: 14, fontWeight: "600" },
  modalSafe: { flex: 1, backgroundColor: W.bg },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: W.border },
  modalClose: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  modalTitle: { flex: 1, color: W.text, fontSize: 18, fontWeight: "600", textAlign: "center" },
  label: { color: W.text, fontSize: 14, fontWeight: "500", marginTop: 20, marginBottom: 8 },
  hint: { color: W.textSecondary, fontSize: 13, marginTop: 6, marginBottom: 20 },
  input: { backgroundColor: W.card, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, color: W.text, fontSize: 15 },
  optionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  optionPill: { backgroundColor: W.card, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, marginBottom: 4 },
  optionPillActive: { backgroundColor: W.text },
  optionPillText: { color: W.text, fontSize: 13 },
  optionPillTextActive: { color: "#FFFFFF", fontWeight: "600" },
  photoActions: { flexDirection: "row", gap: 10, marginBottom: 20 },
  photoBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: W.card, borderRadius: 12, paddingVertical: 14, borderWidth: 1, borderColor: W.border },
  photoBtnText: { color: W.text, fontSize: 14, fontWeight: "500" },
  photoPreview: { position: "relative", alignSelf: "flex-start", marginBottom: 20 },
  photoThumb: { width: 120, height: 120, borderRadius: 12 },
  removePhoto: { position: "absolute", top: -6, right: -6, backgroundColor: "#FFFFFF", borderRadius: 12 },
  agreementBox: { backgroundColor: W.card, borderRadius: 12, padding: 14, marginTop: 8 },
  agreementText: { color: W.textSecondary, fontSize: 13, lineHeight: 20 },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 20, marginBottom: 20 },
  switchLabel: { flex: 1, marginRight: 12, color: W.text, fontSize: 15, fontWeight: "500" },
});
