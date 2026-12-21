import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { theme } from "@/src/theme";
import { light } from "@/src/theme/light";

export function LoadingState({ title, detail, dark=false, compact=false }: {
  title:string; detail:string; dark?:boolean; compact?:boolean;
}) {
  const colors = dark ? theme.colors : light;
  return <View accessible accessibilityRole="progressbar" accessibilityState={{busy:true}}
    accessibilityLiveRegion="polite" accessibilityLabel={title + ". " + detail}
    style={[styles.box,compact && styles.compact]}>
    <View style={[styles.icon,{backgroundColor:dark ? theme.colors.cardElevated : light.chip}]}>
      <ActivityIndicator color={colors.text} size="small" />
    </View>
    <Text style={[styles.title,{color:colors.text}]}>{title}</Text>
    <Text style={[styles.detail,{color:colors.textSecondary}]}>{detail}</Text>
  </View>;
}

const styles = StyleSheet.create({
  box:{width:"100%",maxWidth:420,minHeight:280,alignSelf:"center",alignItems:"center",justifyContent:"center",padding:22,gap:7},
  compact:{minHeight:150,padding:16},
  icon:{width:42,height:42,borderRadius:13,alignItems:"center",justifyContent:"center",marginBottom:6},
  title:{fontSize:17,fontWeight:"600",textAlign:"center"},
  detail:{fontSize:14,lineHeight:20,textAlign:"center"},
});
