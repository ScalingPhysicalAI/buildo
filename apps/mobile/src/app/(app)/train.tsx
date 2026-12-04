import { router, useFocusEffect } from "expo-router";
import { Briefcase, ChevronRight, Hospital, House, Layers, Store, Warehouse } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Card } from "../../components/Card";
import { useAuth } from "../../lib/auth-context";
import { useSkills } from "../../lib/skills-context";
import { useTheme } from "../../lib/theme-context";
import type { UseCase } from "../../lib/use-cases";
import type { SkillCatalogEntry } from "../../lib/skills-api";
import { fonts, radii, spacing, type Colors } from "../../theme";

const GREETINGS = [
  "Let's make today count.",
  "Ready to collect data?",
  "One skill at a time.",
  "Keep building.",
  "Small steps, steady progress.",
];

// Built-in groups keep their icons; groups added from the dashboard use Layers.
const USE_CASE_ICON: Record<string, typeof House> = {
  HOME: House,
  SHOP: Store,
  OFFICE: Briefcase,
  WAREHOUSE: Warehouse,
  HOSPITAL: Hospital,
};

function pickGreeting() {
  return GREETINGS[Math.floor(Math.random() * GREETINGS.length)];
}

function useCaseProgress(useCase: UseCase, catalog: SkillCatalogEntry[]) {
  const total = useCase.skillSlugs.length;
  const done = useCase.skillSlugs.filter((slug) => {
    const entry = catalog.find((s) => s.slug === slug);
    return !!entry?.collection && entry.collection.status !== "FAILED";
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
  const firstName = user?.name?.split(" ")[0] ?? "there";
  const [greeting, setGreeting] = useState(pickGreeting);

  useFocusEffect(
    useCallback(() => {
      setGreeting(pickGreeting());
      refreshCatalog().catch(() => {});
    }, [refreshCatalog])
  );

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={[styles.scroll, { paddingTop: insets.top + spacing.sm }]}
    >
      <Text style={styles.greeting}>Hi, {firstName}</Text>
      <Text style={styles.greetingSub}>{greeting}</Text>

      {useCases.map((useCase) => (
        <UseCaseCard key={useCase.key} useCase={useCase} catalog={catalog} />
      ))}
    </ScrollView>
  );
}

const makeStyles = (colors: Colors) =>
  StyleSheet.create({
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
