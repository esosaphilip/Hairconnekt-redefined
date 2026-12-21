import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ScrollView, ActivityIndicator } from 'react-native';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { mapHttpError } from '../../../utils/error-messages';
import { useLanguage } from '@/contexts/LanguageContext';
import { ApiError } from '@/services/apiClient';
import { listPublicStaff } from '@/services/teamService';
import { buildStepPlan, buildBookingStepPath, stepCounterFor, reconcileStaffPick, resolveBookingStaffId } from '@/utils/teamClient';
import { formatAbsenceRange } from '@/utils/teamFormat';
import type { PublicStaffListItem } from '@/types/team';
import { useHardwareBack } from '@/hooks/useHardwareBack';

const normalizeParam = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value[0] ?? '' : value ?? '';

// Design screen 16/17 initials palette — theme tokens only, cycled per person.
const AVATAR_PALETTE = [
  { bg: colors.primaryLight, fg: colors.primary },
  { bg: colors.tealLight, fg: colors.teal },
  { bg: colors.orangeLight, fg: colors.orange },
  { bg: colors.infoLight, fg: colors.blue },
];

const initialOf = (name: string): string => (name.trim().charAt(0) || '?').toUpperCase();

export default function ClientBookingStaff() {
  const router = useRouter();
  const { providerId, selectedServiceIds, totalPrice, totalSteps, noneOffers, serviceNames, totalDuration } =
    useLocalSearchParams<{
      providerId: string;
      selectedServiceIds: string;
      totalPrice: string;
      totalSteps: string;
      noneOffers: string;
      serviceNames: string;
      totalDuration: string;
    }>();
  const { t, lang } = useLanguage();

  const providerIdValue = normalizeParam(providerId);
  const selectedServiceIdsValue = normalizeParam(selectedServiceIds);
  const totalPriceValue = normalizeParam(totalPrice);
  const serviceNamesValue = normalizeParam(serviceNames);
  const totalDurationValue = normalizeParam(totalDuration);
  const noneOffersValue = normalizeParam(noneOffers) === '1';
  const totalStepsValue = Number(normalizeParam(totalSteps)) || 5;

  const [isLoading, setIsLoading] = useState(!noneOffersValue);
  const [errorMessage, setErrorMessage] = useState('');
  const [errorVisible, setErrorVisible] = useState(false);
  const [staff, setStaff] = useState<PublicStaffListItem[]>([]);
  const [pickedStaffId, setPickedStaffId] = useState<string | null>(null);
  // A successful load with nobody offering the services shows screen 18, exactly like the route flag.
  const [emptyOffers, setEmptyOffers] = useState(false);

  const serviceIds = useMemo(
    () => selectedServiceIdsValue.split(',').map((id) => id.trim()).filter(Boolean),
    [selectedServiceIdsValue],
  );

  // Reload on every focus: coming back from the date & time step (e.g. "Ändern") must show a
  // fresh list, not a stale "nobody offers" result from an earlier scope.
  useFocusEffect(
    useCallback(() => {
      if (noneOffersValue || !providerIdValue) {
        setIsLoading(false);
        return;
      }
      let active = true;
      const load = async () => {
        try {
          setIsLoading(true);
          setErrorVisible(false);
          // A stale empty result must not hide the loader or block „Weiter" while we load.
          setEmptyOffers(false);
          const list = await listPublicStaff(providerIdValue, { serviceIds });
          if (!active) return;
          setStaff(list);
          // A person who no longer offers the services must not stay picked.
          setPickedStaffId((previous) => reconcileStaffPick(previous, list));
          setEmptyOffers(list.length === 0);

          // Defensive: with a single offering person the person step is skipped entirely.
          const plan = buildStepPlan({ teamMode: true, offeringStaffIds: list.map((s) => s.id) });
          if (plan.staffStepSkipped && plan.skippedStaffId) {
            router.replace({
              pathname: '/(client)/booking/datetime',
              params: {
                providerId: providerIdValue,
                selectedServiceIds: selectedServiceIdsValue,
                totalPrice: totalPriceValue,
                teamMode: '1',
                totalSteps: String(plan.totalSteps),
                staffId: plan.skippedStaffId,
                staffName: list.find((s) => s.id === plan.skippedStaffId)?.displayName ?? '',
                serviceNames: serviceNamesValue,
                totalDuration: totalDurationValue,
              },
            });
          }
        } catch (error) {
          if (!active) return;
          const status = error instanceof ApiError ? error.status : undefined;
          setErrorMessage(mapHttpError(status, undefined, lang));
          setErrorVisible(true);
          setStaff([]);
          setEmptyOffers(false);
        } finally {
          if (active) setIsLoading(false);
        }
      };
      void load();
      return () => {
        active = false;
      };
    }, [providerIdValue, noneOffersValue, selectedServiceIdsValue]),
  );

  const plan = useMemo(
    () => buildStepPlan({ teamMode: true, offeringStaffIds: staff.map((s) => s.id) }),
    [staff],
  );
  const counter = stepCounterFor(plan, 'staff') ?? { number: 2, total: totalStepsValue };

  const durationLabel = useMemo(() => {
    const mins = Number(totalDurationValue) || 0;
    if (mins <= 0) return '';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const parts: string[] = [];
    if (h > 0) parts.push(`${h} ${t('appointmentsHours')}`);
    if (m > 0) parts.push(`${m} ${t('appointmentsMinutes')}`);
    return parts.join(' ');
  }, [totalDurationValue, t]);

  const goToDate = () => {
    const staffId = resolveBookingStaffId(plan, pickedStaffId) ?? '';
    const staffName = staffId ? staff.find((s) => s.id === staffId)?.displayName ?? '' : '';
    router.push({
      pathname: '/(client)/booking/datetime',
      params: {
        providerId: providerIdValue,
        selectedServiceIds: selectedServiceIdsValue,
        totalPrice: totalPriceValue,
        teamMode: '1',
        totalSteps: String(plan.totalSteps),
        staffId,
        staffName,
        serviceNames: serviceNamesValue,
        totalDuration: totalDurationValue,
      },
    });
  };

  // The booking screens are tab routes, so back() leaves the flow — go to the services step explicitly.
  const goToServices = () => {
    router.push(buildBookingStepPath('services', { providerId: providerIdValue }) as any);
  };
  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  useHardwareBack(goToServices);

  const renderHeader = () => (
    <View style={styles.header}>
      <TouchableOpacity
        style={styles.backButton}
        onPress={goToServices}
        accessibilityRole="button"
        accessibilityLabel={t('back')}
      >
        <Feather name="arrow-left" size={24} color={colors.primary} />
      </TouchableOpacity>
      <Text style={styles.stepText}>
        {t('bookingStep')} {counter.number} {t('bookingOf')} {counter.total}
      </Text>
      <View style={{ width: 44 }} />
    </View>
  );

  const renderSummary = () => (
    <View style={styles.summaryCard}>
      <Text style={styles.summaryServices} numberOfLines={2}>
        <Text style={styles.summaryServicesName}>{serviceNamesValue}</Text>
        {durationLabel ? ` · ${durationLabel}` : ''}
      </Text>
      <Text style={styles.summaryPrice}>€{Number(totalPriceValue || 0).toFixed(2).replace('.', ',')}</Text>
    </View>
  );

  // ─── Screen 18 — nobody offers the combination ───────────────────────────
  if (noneOffersValue || emptyOffers) {
    return (
      <SafeAreaView style={styles.safeContainer}>
        {renderHeader()}
        <View style={styles.content}>
          <Text style={styles.title}>{t('teamClientChooseTitle')}</Text>
          {renderSummary()}
          <View style={styles.noneCard}>
            <View style={styles.noneIconCircle}>
              <Feather name="users" size={28} color={colors.warningIcon} />
            </View>
            <Text style={styles.noneTitle}>{t('teamClientNoneOffersTitle')}</Text>
            <Text style={styles.noneText}>{t('teamClientNoneOffersText')}</Text>
          </View>
        </View>
        <View style={styles.footer}>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={goToServices}
            accessibilityRole="button"
          >
            <Text style={styles.primaryButtonText}>{t('teamClientChangeServices')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeContainer}>
      {renderHeader()}

      <GermanErrorBanner visible={errorVisible} message={errorMessage} />

      {isLoading ? (
        <ActivityIndicator size="large" color={colors.coral} style={{ marginTop: spacing.xxl }} />
      ) : (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Text style={styles.title}>{t('teamClientChooseTitle')}</Text>
          {renderSummary()}
          <Text style={styles.hint}>{t('teamClientOnlyOfferingHint')}</Text>

          {/* Screen 17 — choose a person (radiogroup) */}
          <View accessibilityRole="radiogroup" accessibilityLabel={t('teamClientChooseTitle')} style={styles.optionsColumn}>
            <TouchableOpacity
              style={[styles.option, pickedStaffId === null && styles.optionSelected]}
              onPress={() => setPickedStaffId(null)}
              accessibilityRole="radio"
              accessibilityState={{ selected: pickedStaffId === null }}
              accessibilityLabel={t('teamClientNoPreference')}
            >
              <View style={[styles.avatar, styles.avatarAny]}>
                <Feather name="users" size={20} color={colors.primary} />
              </View>
              <View style={styles.optionTexts}>
                <Text style={styles.optionName}>{t('teamClientNoPreference')}</Text>
                <Text style={styles.optionSub}>{t('teamClientNoPreferenceSub')}</Text>
              </View>
              <View style={[styles.radioRing, pickedStaffId === null && styles.radioRingSelected]}>
                {pickedStaffId === null && <View style={styles.radioDot} />}
              </View>
            </TouchableOpacity>

            {staff.map((person, index) => {
              const palette = AVATAR_PALETTE[index % AVATAR_PALETTE.length];
              const isSelected = pickedStaffId === person.id;
              return (
                <TouchableOpacity
                  key={person.id}
                  style={[styles.option, isSelected && styles.optionSelected]}
                  onPress={() => setPickedStaffId(person.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={person.displayName}
                >
                  <View style={[styles.avatar, { backgroundColor: palette.bg }]}>
                    <Text style={[styles.avatarInitial, { color: palette.fg }]}>{initialOf(person.displayName)}</Text>
                  </View>
                  <View style={styles.optionTexts}>
                    <Text style={styles.optionName}>{person.displayName}</Text>
                    {person.absence ? (
                      <Text style={styles.optionAbsence}>
                        {t('teamClientNotAvailable').replace('{range}', formatAbsenceRange(person.absence, lang))}
                      </Text>
                    ) : (
                      <Text style={styles.optionSub}>{person.workingDaysLabel}</Text>
                    )}
                  </View>
                  <View style={[styles.radioRing, isSelected && styles.radioRingSelected]}>
                    {isSelected && <View style={styles.radioDot} />}
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      )}

      <View style={styles.footer}>
        <TouchableOpacity
          style={[styles.primaryButton, isLoading && styles.primaryButtonDisabled]}
          onPress={goToDate}
          disabled={isLoading}
          accessibilityRole="button"
        >
          <Text style={styles.primaryButtonText}>{t('next')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, height: layout.headerHeight },
  backButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxxxl },
  title: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary, marginBottom: spacing.md },

  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.primaryLight,
    borderRadius: borderRadius.md,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  summaryServices: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textPrimary },
  summaryServicesName: { fontFamily: fonts.bodyBold, color: colors.textPrimary },
  summaryPrice: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },

  hint: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.md },

  optionsColumn: { gap: spacing.sm },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 72,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.md,
    borderWidth: spacing.xxxs,
    borderColor: colors.textMuted3,
    backgroundColor: colors.background,
    gap: spacing.sm,
  },
  optionSelected: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  avatar: { width: layout.avatarSm, height: layout.avatarSm, borderRadius: borderRadius.full, alignItems: 'center', justifyContent: 'center' },
  avatarAny: { backgroundColor: colors.surface },
  avatarInitial: { fontFamily: fonts.heading, fontWeight: '700', fontSize: fontSizes.md },
  optionTexts: { flex: 1, gap: spacing.xxxs },
  optionName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  optionSub: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  optionAbsence: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.warningIcon },
  radioRing: { width: 24, height: 24, borderRadius: borderRadius.full, borderWidth: spacing.xxxs, borderColor: colors.textMuted3, alignItems: 'center', justifyContent: 'center' },
  radioRingSelected: { borderColor: colors.coral },
  radioDot: { width: 12, height: 12, borderRadius: borderRadius.full, backgroundColor: colors.coral },

  noneCard: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surfaceCard,
    borderRadius: borderRadius.md,
    ...shadows.card,
  },
  noneIconCircle: { width: 64, height: 64, borderRadius: borderRadius.full, backgroundColor: colors.orangeLight, alignItems: 'center', justifyContent: 'center' },
  noneTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.textPrimary, textAlign: 'center' },
  noneText: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textSecondary, textAlign: 'center', lineHeight: spacing.lg },

  footer: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.lg, borderTopWidth: spacing.unit, borderTopColor: colors.border, backgroundColor: colors.background },
  primaryButton: { height: layout.buttonHeight, borderRadius: borderRadius.md, backgroundColor: colors.coral, alignItems: 'center', justifyContent: 'center', ...shadows.button },
  primaryButtonDisabled: { backgroundColor: colors.border },
  primaryButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.surface },
});
