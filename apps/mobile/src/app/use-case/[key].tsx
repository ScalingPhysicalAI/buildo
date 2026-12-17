import { Redirect, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Check, ChevronRight, Lock, X } from "lucide-react-native";
import { useCallback, useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Card } from "../../components/Card";
import { useSkills } from "../../lib/skills-context";
import { useTheme } from "../../lib/theme-context";
import { getUseCase } from "../../lib/use-cases";
import { fonts, radii, spacing, type Colors } from "../../theme";
import { isSkillDone } from "../../lib/skill-status";

function closeOrGoTrain() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace("/(app)/train");
  }
}

export default function UseCaseScreen() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const { catalog, useCases, refreshCatalog } = useSkills();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();

  useFocusEffect(
    useCallback(() => {
      refreshCatalog().catch(() => {});
    }, [refreshCatalog])
  );

  const useCase = getUseCase(key, useCases);
  if (!useCase) return <Redirect href="/(app)/train" />;

  const total = useCase.skillSlugs.length;
  const done = useCase.skillSlugs.filter((slug) => {
    const entry = catalog.find((s) => s.slug === slug);
    return isSkillDone(entry?.collection);
  }).length;

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.md }]}
    >
      <Pressable onPress={closeOrGoTrain} style={styles.closeBtn} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
        <X size={20} color={colors.textPrimary} />
      </Pressable>

      <Text style={styles.title}>{useCase.title}</Text>
      <Text style={styles.summary}>
        {done} of {total} skill{total === 1 ? "" : "s"} recorded.
      </Text>

      {useCase.skillSlugs.map((slug) => {
        const entry = catalog.find((s) => s.slug === slug);
        const isDone = isSkillDone(entry?.collection);

        return (
          <Pressable key={slug} onPress={() => router.push(`/skill/${slug}`)}>
            <Card style={styles.itemCard}>
              <View style={[styles.itemIcon, isDone && styles.itemIconDone]}>
                {isDone ? <Check size={18} color={colors.success} /> : <Lock size={14} color={colors.sandDark} />}
              </View>
              <Text style={styles.itemName}>{entry?.name ?? slug}</Text>
              <ChevronRight size={18} color={colors.textMuted} />
            </Card>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
  scroll: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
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
    fontSize: 30,
    color: colors.textPrimary,
  },
  summary: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.textMuted,
    marginTop: spacing.xs,
    marginBottom: spacing.lg,
    lineHeight: 20,
  },
  itemCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  itemIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.sandSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  itemIconDone: {
    backgroundColor: colors.successSurface,
  },
  itemName: {
    flex: 1,
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: colors.textPrimary,
  },
});
