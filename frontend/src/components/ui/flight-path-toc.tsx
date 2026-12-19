import React, { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";

// Native equivalent of the MC² Flight Path TOC. Measure each waypoint so
// multiline labels and system font scaling keep the plane centred on its row.
const PLANE = "M 0 11.2 C -1.1 11.2 -1.75 10.1 -1.75 8.4 L -1.75 2.6 L -9.9 -0.9 C -10.6 -1.22 -10.85 -1.95 -10.55 -2.62 C -10.3 -3.18 -9.75 -3.4 -9.1 -3.18 L -1.75 -1.0 L -1.75 -6.3 L -4.5 -8.1 C -4.9 -8.35 -5.0 -8.82 -4.78 -9.22 C -4.58 -9.58 -4.18 -9.7 -3.78 -9.55 L 0 -8.5 L 3.78 -9.55 C 4.18 -9.7 4.58 -9.58 4.78 -9.22 C 5.0 -8.82 4.9 -8.35 4.5 -8.1 L 1.75 -6.3 L 1.75 -1.0 L 9.1 -3.18 C 9.75 -3.4 10.3 -3.18 10.55 -2.62 C 10.85 -1.95 10.6 -1.22 9.9 -0.9 L 1.75 2.6 L 1.75 8.4 C 1.75 10.1 1.1 11.2 0 11.2 Z";
type Step = { key: string; label: string };

export default function FlightPathToc({ steps, status, activeStep, onSelect }: {
  steps: Step[];
  status: Record<string, boolean>;
  activeStep: string | null;
  onSelect: (key: string) => void;
}) {
  const [centres, setCentres] = useState<Record<string, number>>({});
  const [position] = useState(() => new Animated.Value(0));
  const [direction] = useState(() => new Animated.Value(0));
  const previous = useRef<number | undefined>(undefined);
  const reduced = useReducedMotion();
  const next = steps.find(step => !status[step.key]);
  const current = activeStep ?? next?.key;
  const target = current ? centres[current] : undefined;

  useEffect(() => {
    if (target === undefined) return;
    const last = previous.current;
    previous.current = target;
    if (last === undefined || reduced) {
      position.setValue(target);
      direction.setValue(last !== undefined && target < last ? 180 : 0);
      return;
    }
    const spring = { stiffness: 205, damping: 26, mass: 0.9, useNativeDriver: Platform.OS !== "web" };
    const animation = Animated.parallel([
      Animated.spring(position, { ...spring, toValue: target }),
      Animated.spring(direction, { ...spring, toValue: target < last ? 180 : 0 }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [direction, position, reduced, target]);

  return (
    <View style={styles.path} testID="onboarding-path">
      <View pointerEvents="none" style={styles.line} />
      {steps.map(step => {
        const done = Boolean(status[step.key]);
        const selected = current === step.key;
        const state = done ? "Completed" : selected ? "Current step" : "Pending";
        return (
          <Pressable
            key={step.key}
            testID={`step-${step.key}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: done, selected }}
            accessibilityLabel={`${step.label}, ${state}`}
            disabled={done}
            onLayout={({ nativeEvent: { layout } }) => {
              const y = layout.y + layout.height / 2;
              setCentres(old => old[step.key] === y ? old : { ...old, [step.key]: y });
            }}
            onPress={() => onSelect(step.key)}
            style={styles.row}
          >
            <View style={styles.node}>
              {done ? <Ionicons name="checkmark-circle" size={18} color="#27272a" /> : <View style={styles.dot} />}
            </View>
            <View style={[styles.labelBox, selected && styles.highlight]}>
              <View style={styles.content}>
                <Text style={[styles.label, selected && styles.active]}>{step.label}</Text>
                <Text style={styles.status}>{state}</Text>
              </View>
              {!done && <Ionicons name="chevron-forward" size={16} color="#71717a" />}
            </View>
          </Pressable>
        );
      })}
      {target !== undefined && (
        <Animated.View pointerEvents="none" accessible={false} style={[styles.plane, {
          transform: [
            { translateY: position },
            { rotate: direction.interpolate({ inputRange: [0, 180], outputRange: ["0deg", "180deg"] }) },
          ],
        }]}>
          <Svg width={24} height={24} viewBox="-12 -12 24 24">
            <Path d={PLANE} fill="#141417" />
          </Svg>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  path: { marginTop: 8 },
  line: { position: "absolute", left: 15, top: 26, bottom: 26, borderLeftWidth: 1.5, borderStyle: "dashed", borderColor: "#b9bbc1" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 3 },
  node: { width: 32, height: 20, backgroundColor: "white", alignItems: "center", justifyContent: "center" },
  dot: { borderWidth: 1.5, borderColor: "#96969f", width: 10, height: 10, borderRadius: 5 },
  plane: { position: "absolute", left: 3, top: -13, width: 26, height: 26, alignItems: "center", justifyContent: "center", backgroundColor: "white" },
  labelBox: { flex: 1, flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 12, borderWidth: 1, borderColor: "transparent", borderRadius: 12 },
  content: { flex: 1 },
  highlight: { borderColor: "#e0e0e5", backgroundColor: "#f5f5f7" },
  label: { fontSize: 15, color: "#44444b" },
  active: { color: "#141417", fontWeight: "600" },
  status: { fontSize: 12, marginTop: 4, color: "#626269" },
});
