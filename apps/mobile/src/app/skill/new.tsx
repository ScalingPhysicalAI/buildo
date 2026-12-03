import { router } from "expo-router";
import { X } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { Alert } from "../../lib/alert";
import { useSkills } from "../../lib/skills-context";
import { useTheme } from "../../lib/theme-context";
import { fonts, radii, spacing, type Colors } from "../../theme";

function closeOrGoHome() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(app)/train");
  }
}

export default function NewCustomSkillScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { createCustomSkill } = useSkills();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleCreate() {
    if (!name.trim()) {
      Alert.alert("Name it first", "Give this skill a name.");
      return;
    }
    setBusy(true);
    try {
      const skill = await createCustomSkill(name.trim());
      router.replace(`/skill/${skill.slug}`);
    } catch (err) {
      Alert.alert("Couldn't create skill", err instanceof Error ? err.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    // ScrollView, not a plain View -- same small-screen safety fix as
    // skill/[slug].tsx, so "Start recording" can't get pushed off-screen.
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={[styles.container, { paddingTop: insets.top + spacing.md, paddingBottom: spacing.xl }]}
    >
      <Pressable onPress={closeOrGoHome} style={styles.closeBtn} hitSlop={12}>
        <X size={20} color={colors.textPrimary} />
      </Pressable>

      <Text style={styles.title}>Add a custom skill</Text>
      <Text style={styles.subtitle}>Not in the list below? Teach Looni a custom skill.</Text>

      <TextField
        label="Skill name"
        placeholder="e.g. Stack the dishwasher"
        value={name}
        onChangeText={setName}
        autoFocus
      />

      <Button label="Start recording" onPress={handleCreate} loading={busy} style={{ marginTop: spacing.md }} />
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  container: {
    backgroundColor: colors.background,
    padding: spacing.lg,
  },
  closeBtn: {
    alignSelf: "flex-end",
    width: 36,
    height: 36,
    borderRadius: radii.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.md,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 24,
    color: colors.textPrimary,
  },
  subtitle: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textMuted,
    marginTop: spacing.xs,
    marginBottom: spacing.lg,
    lineHeight: 20,
  },
});
