import { useEffect, useState } from "react";
import { Animated, Pressable, StyleSheet, TextInput, type TextInputInstance, type TextInputProps, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";

export default function FloatingLabelInput({ label, dark, secureTextEntry, placeholder, style, ...props }:
  TextInputProps & { label: string; dark?: boolean; value: string; ref?: React.Ref<TextInputInstance> }) {
  const [focus, setFocus] = useState(false);
  const [show, setShow] = useState(false);
  const raised = focus || !!props.value;
  const [motion] = useState(() => new Animated.Value(raised ? 1 : 0));
  const reduce = useReducedMotion();
  useEffect(() => {
    const transition = Animated.timing(motion, { toValue: raised ? 1 : 0, duration: reduce ? 0 : 160, useNativeDriver: false });
    transition.start();
    return () => transition.stop();
  }, [raised, motion, reduce]);
  const ink = dark ? "#fff" : "#151515";
  const secondary = dark ? "#ccc" : "#5a5a5a";
  return <View style={style}>
    <TextInput {...props} accessibilityLabel={props.accessibilityLabel ?? label}
      secureTextEntry={secureTextEntry && !show} placeholder={focus ? placeholder : undefined}
      onFocus={e => { setFocus(true); props.onFocus?.(e); }} onBlur={e => { setFocus(false); props.onBlur?.(e); }}
      style={[styles.input, { color: ink, backgroundColor: dark ? "#161616" : "#fff",
        paddingRight: secureTextEntry ? 48 : 14, borderColor: focus ? ink : dark ? "#494949" : "#d1d1d1" }]} />
    <Animated.Text accessible={false} aria-hidden pointerEvents="none" numberOfLines={1}
      style={{ position: "absolute", left: 15, right: secureTextEntry ? 44 : 12, color: secondary,
        top: motion.interpolate({ inputRange: [0, 1], outputRange: [18, 6] }),
        fontSize: motion.interpolate({ inputRange: [0, 1], outputRange: [16, 12] }) }}>
      {label}
    </Animated.Text>
    {secureTextEntry && <Pressable accessibilityRole="button" disabled={props.editable === false}
      accessibilityLabel={(show ? "Hide " : "Show ") + label.toLowerCase()} onPress={() => setShow(!show)} style={styles.eye}>
      <Ionicons name={show ? "eye-off-outline" : "eye-outline"} color={secondary} size={19} />
    </Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  input: { height: 56, borderRadius: 12, borderWidth: 1, fontSize: 16, paddingLeft: 14, paddingTop: 20, paddingBottom: 5 },
  eye: { position: "absolute", right: 2, top: 6, width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
