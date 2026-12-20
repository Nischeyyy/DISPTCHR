import { Tabs } from "expo-router";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LiquidTabBar } from "@/src/ui/LiquidTabBar";
import { useNotifications } from "@/src/context/NotificationsContext";

function BellIcon({ color, focused, count }: { color: string; focused: boolean; count: string }) {
  return (
    <View>
      <Ionicons
        aria-hidden
        name={focused ? "notifications" : "notifications-outline"}
        size={22}
        color={color}
      />
      {count !== "" && (
        <View
          style={{
            position: "absolute",
            top: -4,
            right: -7,
            backgroundColor: "#BE202B",
            borderRadius: 7,
            minWidth: 14,
            height: 14,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 2,
          }}
        >
          <Text style={{ color: "#fff", fontSize: 9, fontWeight: "700" }}>
            {count}
          </Text>
        </View>
      )}
    </View>
  );
}

export default function TabsLayout() {
  const { unreadCount } = useNotifications();
  const count = unreadCount > 99 ? "99+" : unreadCount > 0 ? String(unreadCount) : "";
  return (
    <Tabs
      tabBar={(props) => <LiquidTabBar {...props} />}
      screenOptions={{ headerShown: false, animation: "none" }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Today",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? "today" : "today-outline"} size={22} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="schedule"
        options={{
          title: "Schedule",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? "calendar" : "calendar-outline"} size={22} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="shifts"
        options={{
          title: "Shifts",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? "list" : "list-outline"} size={22} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: "Alerts",
          tabBarAccessibilityLabel: count ? `Alerts, ${count} unread` : "Alerts",
          tabBarIcon: ({ color, focused }) => (
            <BellIcon count={count} color={String(color)} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="community"
        options={{
          title: "Community",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons name={focused ? "people" : "people-outline"} size={22} color={String(color)} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? "person-circle" : "person-circle-outline"}
              size={26}
              color={String(color)}
            />
          ),
        }}
      />
    </Tabs>
  );
}
