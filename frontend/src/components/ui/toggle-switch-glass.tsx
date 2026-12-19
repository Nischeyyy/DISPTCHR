import { useEffect, useState } from "react";
import { Animated, Pressable, StyleSheet, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useReducedMotion } from "react-native-reanimated";

export default function GlassSwitch({ label, value, onChange, disabled }: {
  label: string; value: boolean; onChange: (next: boolean) => void; disabled?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [position] = useState(() => new Animated.Value(value ? 20 : 0));
  const reduce = useReducedMotion();
  useEffect(() => {
    const toValue = value ? 20 : 0;
    if (reduce) { position.setValue(toValue); return; }
    const spring = Animated.spring(position, { toValue, stiffness: 750, damping: 38, mass: .6, useNativeDriver: false });
    spring.start();
    return () => spring.stop();
  }, [value, position, reduce]);
  return <Pressable accessibilityRole="switch" accessibilityState={{ checked: value, disabled: !!disabled }}
    accessibilityLabel={label} disabled={disabled} onPress={() => onChange(!value)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={[styles.touch, { opacity: disabled ? .5 : 1, borderColor: focused ? "#777" : "transparent" }]}>
    {({ pressed }) => <View style={[styles.track, { backgroundColor: value ? "#202020" : "#dedede" }]}>
      <View style={value ? styles.line : styles.circle} />
      <Animated.View style={[styles.thumb, { transform: [{ translateX: position }, { scale: pressed && !reduce ? 1.08 : 1 }] }]}>
        <LinearGradient colors={["#fff", "#fafafa", "#eaeaea"]} style={styles.glass} />
      </Animated.View>
    </View>}
  </Pressable>;
}

const styles = StyleSheet.create({
  touch: { height: 44, justifyContent: "center", paddingHorizontal: 4, borderWidth: 1, borderRadius: 24 },
  track: { width: 51, height: 31, borderRadius: 16, padding: 2 },
  thumb: { width: 27, height: 27, borderRadius: 14, boxShadow: "0 2px 4px #0003" },
  glass: { flex: 1, borderRadius: 14, borderColor: "#ffffffaa", borderWidth: 1 },
  circle: { position: "absolute", right: 7, top: 12, width: 7, height: 7, borderWidth: 1, borderColor: "#888", borderRadius: 5 },
  line: { position: "absolute", left: 10, top: 11, width: 2, height: 9, borderRadius: 1, backgroundColor: "#fff" },
});
