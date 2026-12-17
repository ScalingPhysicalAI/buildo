import { router, useFocusEffect } from "expo-router";
import { Briefcase, ChevronRight, Hospital, House, Layers, Store, Upload, Warehouse } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Card } from "../../components/Card";
import { tourTarget } from "../../lib/app-tour";
import { useAuth } from "../../lib/auth-context";
import { listSavedRecordings, type SavedRecording } from "../../lib/glasses/episode-storage";
import { useSkills } from "../../lib/skills-context";
import { useTheme } from "../../lib/theme-context";
import type { UseCase } from "../../lib/use-cases";
import type { SkillCatalogEntry } from "../../lib/skills-api";
import { fonts, radii, spacing, type Colors } from "../../theme";
import { isSkillDone } from "../../lib/skill-status";

// Built-in groups keep their icons; groups added from the dashboard use Layers.
const USE_CASE_ICON: Record<string, typeof House> = {
  HOME: House,
  SHOP: Store,
  OFFICE: Briefcase,
  WAREHOUSE: Warehouse,
  HOSPITAL: Hospital,
};

/** "4 of 12 skills recorded": something useful under the greeting. */
function progressLine(catalog: SkillCatalogEntry[]): string {
  const live = catalog.filter((s) => !s.isCustom);
  if (!live.length) return "Pick a skill below to record it.";
  const done = live.filter((s) => isSkillDone(s.collection)).length;
  return `${done} of ${live.length} skills recorded`;
}

function useCaseProgress(useCase: UseCase, catalog: SkillCatalogEntry[]) {
  const total = useCase.skillSlugs.length;
  const done = useCase.skillSlugs.filter((slug) => {
    const entry = catalog.find((s) => s.slug === slug);
    return isSkillDone(entry?.collection);
  }).length;
  return { done, total };
}

function UseCaseCard({ useCase, catalog }: { useCase: UseCase; catalog: SkillCatalogEntry[] }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { done, total } = useCaseProgress(useCase, catalog);
  const Icon = USE_CASE_ICON[useCase.key] ?? Layers;
  const complete = done === total;

  return (
    <Pressable onPress={() => router.push(`/use-case/${useCase.key}`)}>
      <Card style={styles.useCaseCard}>
        <View style={styles.useCaseIcon}>
          <Icon size={22} color={colors.sandDark} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.useCaseTitle}>{useCase.title}</Text>
          <Text style={styles.useCaseDescription}>{useCase.description}</Text>
          <Text style={[styles.useCaseProgress, complete && styles.useCaseProgressDone]}>
            {done}/{total} skills
          </Text>
        </View>
        <ChevronRight size={18} color={colors.textMuted} />
      </Card>
    </Pressable>
  );
}

export default function TrainScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { user } = useAuth();
  const { catalog, useCases, refreshCatalog } = useSkills();
  const firstName = user?.name?.trim().split(" ")[0] || "there";
  // Recordings still on the phone, i.e. not uploaded yet.
  const [waiting, setWaiting] = useState<SavedRecording[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const reload = useCallback(
    () =>
      refreshCatalog().then(
        () => setLoadFailed(false),
        () => setLoadFailed(true)
      ),
    [refreshCatalog]
  );
  const onPullRefresh = useCallback(async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  }, [reload]);

  useFocusEffect(
    useCallback(() => {
      reload();
      try {
        setWaiting(listSavedRecordings());
      } catch (err) {
        console.warn("[train] couldn't list saved recordings:", err);
      }
    }, [reload])
  );

  // Only real catalog skills (the debug screen's test recordings use made-up
  // names). If the catalog couldn't load (offline), show them all: that's
  // exactly when the collector needs to know recordings are still waiting.
  const pending = catalog.length ? waiting.filter((w) => catalog.some((c) => c.slug === w.skillSlug)) : waiting;

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.sm }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={colors.sandDark} colors={[colors.accent]} />}
    >
      <Text style={styles.greeting}>Hi, {firstName}</Text>
      <Text style={styles.greetingSub}>{progressLine(catalog)}</Text>

      {pending.length > 0 && (
        <Pressable onPress={() => router.push(`/skill/${pending[0].skillSlug}`)} style={styles.waitingBanner}>
          <Upload size={18} color={colors.sandDark} />
          <View style={{ flex: 1 }}>
            <Text style={styles.waitingTitle}>
              {pending.length === 1 ? "1 recording isn't uploaded yet" : `${pending.length} recordings aren't uploaded yet`}
            </Text>
            <Text style={styles.waitingSub}>
              {[...new Set(pending.map((w) => w.skillName))].join(", ")} · tap to upload
            </Text>
          </View>
          <ChevronRight size={18} color={colors.textMuted} />
        </Pressable>
      )}

      <View ref={tourTarget("skills")} collapsable={false} style={styles.list}>
        {catalog.length === 0 ? (
          loadFailed ? (
            <Card style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>Couldn&apos;t load skills</Text>
              <Text style={styles.emptyText}>Check your internet, then pull down to refresh.</Text>
            </Card>
          ) : (
            [0, 1, 2].map((i) => <View key={i} style={styles.skeleton} />)
          )
        ) : (
          useCases.map((useCase) => <UseCaseCard key={useCase.key} useCase={useCase} catalog={catalog} />)
        )}
      </View>
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
    list: {
      gap: 12,
    },
    skeleton: {
      height: 112,
      borderRadius: radii.lg,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      opacity: 0.6,
    },
    emptyCard: {
      alignItems: "center",
      paddingVertical: spacing.xl,
    },
    emptyTitle: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 16,
      color: colors.textPrimary,
    },
    emptyText: {
      fontFamily: fonts.body,
      fontSize: 13,
      color: colors.textMuted,
      marginTop: spacing.xs,
      textAlign: "center",
    },
    scroll: {
      padding: spacing.lg,
      paddingBottom: spacing.xxl,
      gap: spacing.sm,
    },
    greeting: {
      fontFamily: fonts.display,
      fontSize: 28,
      color: colors.textPrimary,
    },
    waitingBanner: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      backgroundColor: colors.sandSurface,
      borderRadius: radii.lg,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    waitingTitle: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 14,
      color: colors.textPrimary,
    },
    waitingSub: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.textMuted,
      marginTop: 2,
    },
    greetingSub: {
      fontFamily: fonts.body,
      fontSize: 14,
      color: colors.textMuted,
      marginTop: 2,
      marginBottom: spacing.md,
    },
    useCaseCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    useCaseIcon: {
      width: 44,
      height: 44,
      borderRadius: radii.pill,
      backgroundColor: colors.sandSurface,
      alignItems: "center",
      justifyContent: "center",
    },
    useCaseTitle: {
      fontFamily: fonts.bodySemiBold,
      fontSize: 16,
      color: colors.textPrimary,
    },
    useCaseDescription: {
      fontFamily: fonts.body,
      fontSize: 12,
      color: colors.textMuted,
      marginTop: 1,
    },
    useCaseProgress: {
      fontFamily: fonts.technical,
      fontSize: 10,
      letterSpacing: 0.3,
      textTransform: "uppercase",
      color: colors.textMuted,
      marginTop: 6,
    },
    useCaseProgressDone: {
      color: colors.accent,
    },
  });
