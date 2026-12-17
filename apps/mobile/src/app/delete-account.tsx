import { router } from "expo-router";
import { useMemo, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text } from "react-native";

import { Button } from "../components/Button";
import { RequireAuth } from "../components/RequireAuth";
import { TextField } from "../components/TextField";
import { Alert } from "../lib/alert";
import { deleteAccount } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import { goBack } from "../lib/navigation";
import { useTheme } from "../lib/theme-context";
import { fonts, spacing, type Colors } from "../theme";

function DeleteAccountScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { refresh } = useAuth();
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  async function confirmDelete() {
    setLoading(true);
    try {
      await deleteAccount(password);
      await refresh();
      router.replace("/login");
      Alert.alert("Account deleted", "Your account and personal details have been deleted.");
    } catch (err) {
      Alert.alert("Couldn't delete the account", err instanceof Error ? err.message : "Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Delete account</Text>
        <Text style={styles.body}>
          This deletes your account for good: your name, email, password and sign-in on every device. Recordings you already uploaded stay with Looni as
          training data, without your name. Recordings not uploaded yet stay on this phone until you delete them.
        </Text>
        <Text style={styles.body}>Enter your password to confirm.</Text>
        <TextField label="Password" secureTextEntry autoComplete="current-password" value={password} onChangeText={setPassword} />
        <Button label="Delete my account" variant="danger" onPress={confirmDelete} loading={loading} disabled={!password} style={{ marginTop: spacing.md }} />
        <Button label="Cancel" variant="secondary" onPress={() => goBack("/settings")} style={{ marginTop: spacing.sm }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export default function DeleteAccountRoute() {
  return (
    <RequireAuth>
      <DeleteAccountScreen />
    </RequireAuth>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    scroll: { flexGrow: 1, padding: spacing.lg, paddingTop: spacing.xxl, gap: spacing.sm },
    title: { fontFamily: fonts.display, fontSize: 28, color: colors.textPrimary, marginBottom: spacing.sm },
    body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21, color: colors.textPrimary },
  });
