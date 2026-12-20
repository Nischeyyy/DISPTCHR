import { Pressable, StyleSheet, Text, View } from "react-native";

export function SwapPages({ page, pages, select, disabled = false, dark = false }: {
  page: number; pages: number; select: (page: number) => void; disabled?: boolean; dark?: boolean;
}) {
  if (pages <= 1) return null;
  const color = dark ? "#fff" : "#171719";
  function button(label: string, next: number) {
    const inactive = disabled || next < 1 || next > pages;
    return <Pressable accessibilityRole="button" accessibilityLabel={label + " page"}
      style={styles.button} disabled={inactive} onPress={() => select(next)}>
      <Text style={{ color, fontWeight: "600", opacity: inactive ? 0.45 : 1 }}>{label}</Text>
    </Pressable>;
  }
  return <View style={styles.row}>
    {button("Previous", page - 1)}
    <Text style={{ color }} accessibilityLiveRegion="polite">Page {page} of {pages}</Text>
    {button("Next", page + 1)}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" },
  button: { paddingHorizontal: 8, minHeight: 44, minWidth: 64, justifyContent: "center" },
});
