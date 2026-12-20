import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

type Props = {
  dark?: boolean;
  history: string[];
  next: string | null;
  navigate: (history: string[]) => void;
};

export function InboxPager({ history, next, navigate, dark }: Props) {
  if (!history.length && !next) return null;
  return (
    <View style={s.row}>
      <Pressable accessibilityRole="button" disabled={!history.length}
        onPress={() => navigate(history.slice(0, -1))} style={[s.button, !history.length && s.disabled]}>
        <Ionicons name="chevron-back" size={16} /><Text style={s.label}>Newer</Text>
      </Pressable>
      <Text style={[s.page, dark && { color: "#ddd" }]}>Page {history.length + 1}</Text>
      <Pressable accessibilityRole="button" disabled={!next}
        onPress={() => next && navigate([...history, next])} style={[s.button, !next && s.disabled]}>
        <Text style={s.label}>Older</Text><Ionicons name="chevron-forward" size={16} />
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14 },
  button: { minHeight: 44, paddingHorizontal: 10, gap: 4, alignItems: 'center', flexDirection: 'row',
    backgroundColor: '#fff', borderColor: '#ddd', borderWidth: 1, borderRadius: 12 },
  disabled: { opacity: 0.45 },
  label: { fontSize: 14, fontWeight: '600', color: '#18181b' },
  page: { color: '#52525b', fontSize: 13 },
});
