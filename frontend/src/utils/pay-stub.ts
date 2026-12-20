import { Linking } from "react-native";

export async function openPayStub(url: string) {
  await Linking.openURL(url);
}
