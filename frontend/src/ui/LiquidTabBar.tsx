import React from "react";
import { View, StyleSheet, Pressable, Platform } from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type LiquidTabBarProps = {
  state: { index: number; routes: { key: string; name: string }[] };
  descriptors: Record<string, { options: { title?: string; tabBarAccessibilityLabel?: string; tabBarIcon?: (props: { focused: boolean; color: string; size: number }) => React.ReactNode } }>;
  navigateToTab: (routeKey: string) => void;
};

const tap = () => {
  if (Platform.OS === "web") return;
  try {
    Haptics.selectionAsync();
  } catch {}
};

/**
 * A clean, solid black-and-white bottom tab bar. No glass, no blur,
 * no moving indicator — just a floating black pill bar with white
 * (active) / gray (inactive) icons and labels.
 */
export function LiquidTabBar({ state, descriptors, navigateToTab }: LiquidTabBarProps) {
  const insets = useSafeAreaInsets();
  const tabs = React.useRef<(React.ComponentRef<typeof Pressable> | null)[]>([]);

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: Math.max(insets.bottom, 14) }]}>
      <View style={styles.bar}>
        <View style={styles.row} accessibilityRole="tablist">
          {state.routes.map((route, index) => {
            const { options } = descriptors[route.key];
            const focused = state.index === index;
            const onPress = () => {
              if (!focused) {
                tap();
                navigateToTab(route.key);
              }
            };
            const icon = options.tabBarIcon
              ? options.tabBarIcon({
                  focused,
                  color: focused ? "#FFFFFF" : "rgba(255,255,255,0.42)",
                  size: 22,
                })
              : null;

            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityLabel={options.tabBarAccessibilityLabel || options.title || route.name}
                aria-selected={focused}
                ref={node => { tabs.current[index] = node; }}
                tabIndex={Platform.OS === "web" ? (focused ? 0 : -1) : undefined}
                onKeyDown={Platform.OS === "web" ? event => {
                  const { key } = event.nativeEvent;
                  const total = state.routes.length;
                  const next = key === "ArrowRight" ? (index + 1) % total
                    : key === "ArrowLeft" ? (index + total - 1) % total
                    : key === "Home" ? 0 : key === "End" ? total - 1 : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  tabs.current[next]?.focus();
                  if (next !== state.index) navigateToTab(state.routes[next].key);
                } : undefined}
                onPress={onPress}
                style={styles.item}
                hitSlop={0}
              >
                <View style={styles.iconWrap}>{icon}</View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const BAR_HEIGHT = 64;

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: 20,
    right: 20,
    alignItems: "center",
  },
  bar: {
    width: "100%",
    height: BAR_HEIGHT,
    borderRadius: 32,
    backgroundColor: "#000000",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 12,
  },
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  item: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  iconWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
});
