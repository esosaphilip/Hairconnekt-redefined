// apps/mobile/src/app/(provider)/team/index.tsx
// 1.0.7 M1 — Owner team list. Screen 3 (empty) + screen 4 (list).
import React, { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { InitialsAvatar } from '../../../components/team/owner/InitialsAvatar';
import { PersonStatusChip } from '../../../components/team/owner/PersonStatusChip';
import { useLanguage } from '@/contexts/LanguageContext';
import { listStaff } from '@/services/teamService';
import { parseTeamError } from '@/utils/teamErrors';
import { emailStatusLabelKey, formatAbsenceRange, workingDaysLabel } from '@/utils/teamFormat';
import { servicesNobodyOffers, staffStatus, currentAbsence } from '@/utils/teamOwner';
import { loadProviderServices, todayIso, type ProviderServiceLite } from '@/utils/teamOwnerData';
import type { Staff } from '@/types/team';
import { useHardwareBack } from '@/hooks/useHardwareBack';

export default function OwnerTeamListScreen() {
  const router = useRouter();
  const { t, lang } = useLanguage();

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToProfile = () => {
    router.replace('/(provider)/profile');
  };
  useHardwareBack(goBackToProfile);

  const [staff, setStaff] = useState<Staff[]>([]);
  const [services, setServices] = useState<ProviderServiceLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setErrorVisible(false);
      const [staffList, serviceList] = await Promise.all([
        listStaff(),
        loadProviderServices().catch(() => [] as ProviderServiceLite[]),
      ]);
      setStaff(Array.isArray(staffList) ? staffList : []);
      setServices(serviceList);
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorStatus(parsed.code === 'VALIDATION' ? 400 : undefined);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
      setStaff([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    load();
  }, [load]);

  const today = todayIso();
  const unoffered = servicesNobodyOffers(services, staff);
  const unofferedNames = unoffered.map((svc) => svc.name).join(', ');

  const openSelfAdd = () => router.push('/(provider)/team/new?self=1');

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </View>
    );
  }

  const isEmpty = staff.length === 0;

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={goBackToProfile}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('teamTitle')}</Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContainer}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <GermanErrorBanner
          visible={errorVisible}
          statusCode={errorStatus}
          message={errorMessage}
          actionLabel={t('appointmentsRetry')}
          onAction={load}
        />

        {isEmpty ? (
          <View style={styles.emptyState}>
            <View style={styles.emptyIcon}>
              <Feather name="users" size={fontSizes.xxxl + fontSizes.xxs} color={colors.primary} />
            </View>
            <Text style={styles.emptyTitle}>{t('teamEmptyTitle')}</Text>
            <Text style={styles.emptyBody}>{t('teamEmptyBody')}</Text>
            <PrimaryButton label={t('teamAddMember')} onPress={() => router.push('/(provider)/team/new')} />
            <View style={styles.selfAddCard}>
              <Text style={styles.selfAddTitle}>{t('teamSelfAddTitle')}</Text>
              <Text style={styles.selfAddBody}>{t('teamSelfAddBody')}</Text>
              <TouchableOpacity
                style={styles.selfAddButton}
                onPress={openSelfAdd}
                accessibilityRole="button"
              >
                <Text style={styles.selfAddButtonText}>{t('teamSelfAddButton')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <>
            <Text style={styles.intro}>{t('teamListIntro')}</Text>

            {unoffered.length > 0 && (
              <View style={styles.warningCard}>
                <Feather name="alert-circle" size={fontSizes.xl} color={colors.warningIcon} />
                <Text style={styles.warningText}>
                  <Text style={styles.warningStrong}>{unofferedNames}</Text>
                  {' '}
                  {t('teamNobodyOffersSuffix')}{' '}
                  <Text
                    style={styles.warningAction}
                    onPress={() => router.push(`/(provider)/team/${staff[0].id}`)}
                    accessibilityRole="link"
                  >
                    {t('teamNobodyOffersAction')}
                  </Text>
                </Text>
              </View>
            )}

            {staff.map((member) => {
              const absence = currentAbsence(member, today);
              const count = member.services.length;
              const parts = [
                `${count} ${count === 1 ? t('teamServicesSingular') : t('teamServicesPlural')}`,
                workingDaysLabel(member.schedule, lang),
              ];
              if (member.emailStatus !== 'none') {
                parts.push(t(emailStatusLabelKey(member.emailStatus)));
              }

              return (
                <TouchableOpacity
                  key={member.id}
                  style={styles.row}
                  onPress={() => router.push(`/(provider)/team/${member.id}`)}
                  accessibilityRole="button"
                >
                  <InitialsAvatar name={member.displayName} size={layout.avatarSm} />
                  <View style={styles.rowBody}>
                    <View style={styles.rowNameLine}>
                      <Text style={styles.rowName} numberOfLines={1}>
                        {member.displayName}
                      </Text>
                      {member.isOwner && (
                        <View style={styles.ownerChip}>
                          <Text style={styles.ownerChipText}>{t('teamOwnerChip')}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {parts.join(' · ')}
                    </Text>
                  </View>
                  <PersonStatusChip
                    kind={staffStatus(member, today)}
                    absenceLabel={
                      absence
                        ? formatAbsenceRange(
                            { startDate: absence.startDate, endDate: absence.endDate },
                            lang,
                          )
                        : undefined
                    }
                  />
                </TouchableOpacity>
              );
            })}
          </>
        )}
      </ScrollView>

      {!isEmpty && (
        <View style={styles.footer}>
          <PrimaryButton
            label={t('teamAddMember')}
            onPress={() => router.push('/(provider)/team/new')}
          />
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  backButton: {
    width: layout.iconButton,
    height: layout.iconButton,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  emptyState: { alignItems: 'center', paddingTop: spacing.xl },
  emptyIcon: {
    width: layout.avatarLg,
    height: layout.avatarLg,
    borderRadius: layout.avatarLg / 2,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  emptyTitle: {
    fontFamily: fonts.heading,
    fontSize: fontSizes.xxl,
    color: colors.primary,
    marginBottom: spacing.xs,
    textAlign: 'center',
  },
  emptyBody: {
    fontFamily: fonts.body,
    fontSize: fontSizes.md,
    lineHeight: fontSizes.md + spacing.xs,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.lg,
  },
  selfAddCard: {
    width: '100%',
    backgroundColor: colors.surfaceCard,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginTop: spacing.lg,
    ...shadows.card,
  },
  selfAddTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: fontSizes.md,
    color: colors.textPrimary,
    marginBottom: spacing.xxs,
  },
  selfAddBody: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textSecondary,
    marginBottom: spacing.md,
  },
  selfAddButton: {
    height: layout.inputHeight,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selfAddButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },

  intro: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  warningCard: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.orangeLight,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  warningText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textPrimary,
  },
  warningStrong: { fontFamily: fonts.bodyBold },
  warningAction: {
    fontFamily: fonts.bodyBold,
    color: colors.warningIcon,
    textDecorationLine: 'underline',
  },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.tabBarHeight,
    padding: spacing.sm,
    backgroundColor: colors.surfaceCard,
    borderRadius: borderRadius.md,
    marginBottom: spacing.sm,
    ...shadows.card,
  },
  rowBody: { flex: 1, gap: spacing.xxxs, minWidth: 0 },
  rowNameLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  rowName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  ownerChip: {
    backgroundColor: colors.primaryLight,
    borderRadius: borderRadius.sm,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.unit,
  },
  ownerChipText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.xs, color: colors.primary },
  rowMeta: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  footer: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
});
