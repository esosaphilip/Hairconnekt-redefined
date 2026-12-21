// apps/mobile/src/app/(provider)/team/new.tsx
// 1.0.7 M1 — Owner team. Screen 5: add a team member (incl. "Mich selbst hinzufügen").
import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { InitialsAvatar } from '../../../components/team/owner/InitialsAvatar';
import { useLanguage } from '@/contexts/LanguageContext';
import { createStaff } from '@/services/teamService';
import { parseTeamError } from '@/utils/teamErrors';
import {
  buildCreateStaffPayload,
  validateStaffForm,
  hasErrors,
  nextConsentOnEmailChange,
  type StaffFormErrors,
} from '@/utils/teamOwner';
import {
  loadOwnerFirstName,
  loadProviderServices,
  loadSalonSchedule,
  type ProviderServiceLite,
} from '@/utils/teamOwnerData';
import type { StaffScheduleDay } from '@/types/team';
import { useHardwareBack } from '@/hooks/useHardwareBack';

export default function OwnerTeamNewScreen() {
  const router = useRouter();
  const { t } = useLanguage();
  const { self } = useLocalSearchParams<{ self?: string }>();
  const isOwner = self === '1';

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToTeam = () => {
    router.replace('/(provider)/team');
  };
  useHardwareBack(goBackToTeam);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [emailConsent, setEmailConsent] = useState(false);
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);

  const [services, setServices] = useState<ProviderServiceLite[]>([]);
  const [salonSchedule, setSalonSchedule] = useState<StaffScheduleDay[]>([]);
  const [hoursUnavailable, setHoursUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<StaffFormErrors>({});
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  // Hours load separately so a failure never looks like "salon closed" ([] days).
  const loadHours = useCallback(async () => {
    try {
      setHoursUnavailable(false);
      const schedule = await loadSalonSchedule();
      setSalonSchedule(schedule);
    } catch {
      setHoursUnavailable(true);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setErrorVisible(false);
      const [serviceList, firstName] = await Promise.all([
        loadProviderServices(),
        isOwner ? loadOwnerFirstName() : Promise.resolve(''),
      ]);
      setServices(serviceList);
      if (isOwner && firstName) setDisplayName(firstName);
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setLoading(false);
    }
  }, [isOwner]);

  useEffect(() => {
    load();
    loadHours();
  }, [load, loadHours]);

  const toggleService = (id: string) => {
    const selecting = !selectedServiceIds.includes(id);
    setSelectedServiceIds((prev) =>
      prev.includes(id) ? prev.filter((svcId) => svcId !== id) : [...prev, id],
    );
    if (selecting && errors.serviceIds) {
      setErrors((prev) => ({ ...prev, serviceIds: undefined }));
    }
  };

  const serviceMeta = (durationMin: number): string => {
    const hours = Math.floor(durationMin / 60);
    const minutes = durationMin % 60;
    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours} ${t('appointmentsHours')}`);
    if (minutes > 0) parts.push(`${minutes} ${t('appointmentsMinutes')}`);
    return parts.join(' ');
  };

  const showConsent = !isOwner && email.trim().length > 0;

  const handleSave = async () => {
    const values = {
      displayName,
      email,
      emailConsent,
      serviceIds: selectedServiceIds,
      isOwner,
    };
    const nextErrors = validateStaffForm(values, { isNew: true, isOwner });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;

    try {
      setSubmitting(true);
      setErrorVisible(false);
      const payload = buildCreateStaffPayload(values, salonSchedule);
      const created = await createStaff(payload);
      router.replace(`/(provider)/team/${created.id}`);
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={goBackToTeam}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {t('teamNewTitle')}
        </Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false}>
        <GermanErrorBanner
          visible={errorVisible}
          message={errorMessage}
          onDismiss={() => setErrorVisible(false)}
        />

        {/* Avatar preview (no photo upload exists yet) */}
        <View style={styles.avatarRow}>
          <InitialsAvatar name={displayName} size={layout.avatarMd} />
        </View>

        {/* Name */}
        <View style={styles.field}>
          <Text style={styles.label}>{t('teamFieldName')}</Text>
          <TextInput
            style={[styles.input, errors.displayName && styles.inputError]}
            value={displayName}
            onChangeText={(text) => {
              setDisplayName(text);
              if (errors.displayName) setErrors((prev) => ({ ...prev, displayName: undefined }));
            }}
            placeholder={t('teamFieldNamePlaceholder')}
            placeholderTextColor={colors.textTertiary}
            autoCapitalize="words"
          />
          {errors.displayName && (
            <View style={styles.errorRow}>
              <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
              <Text style={styles.errorText}>
                {errors.displayName === 'tooLong'
                  ? t('teamFieldNameTooLong')
                  : t('teamFieldNameError')}
              </Text>
            </View>
          )}
        </View>

        {/* E-mail (never shown for the owner) */}
        {!isOwner && (
          <View style={styles.field}>
            <Text style={styles.label}>{t('teamFieldEmail')}</Text>
            <TextInput
              style={[styles.input, errors.email && styles.inputError]}
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                setEmailConsent((prev) => nextConsentOnEmailChange(email, text, prev));
                if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
              }}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              placeholderTextColor={colors.textTertiary}
            />
            {errors.email && (
              <View style={styles.errorRow}>
                <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
                <Text style={styles.errorText}>{t('teamFieldEmailError')}</Text>
              </View>
            )}
          </View>
        )}

        {/* GDPR consent — shown and required as soon as an e-mail is entered */}
        {showConsent && (
          <View>
            <TouchableOpacity
              style={styles.consentRow}
              onPress={() => {
                setEmailConsent((prev) => !prev);
                if (errors.emailConsent) setErrors((prev) => ({ ...prev, emailConsent: undefined }));
              }}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: emailConsent }}
            >
              <View style={[styles.checkbox, emailConsent && styles.checkboxOn]}>
                {emailConsent && (
                  <Feather name="check" size={fontSizes.md} color={colors.background} />
                )}
              </View>
              <Text style={styles.consentText}>{t('teamConsentNew')}</Text>
            </TouchableOpacity>
            {errors.emailConsent && (
              <View style={styles.errorRow}>
                <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
                <Text style={styles.errorText}>{t('teamConsentRequired')}</Text>
              </View>
            )}
          </View>
        )}

        {/* Services */}
        <View style={styles.field}>
          <Text style={styles.sectionHeading}>{t('teamServicesHeadingAdd')}</Text>
          {errors.serviceIds && (
            <View style={styles.errorRow}>
              <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
              <Text style={styles.errorText}>{t('teamServicesError')}</Text>
            </View>
          )}
          {services.map((service) => {
            const checked = selectedServiceIds.includes(service.id);
            return (
              <TouchableOpacity
                key={service.id}
                style={styles.serviceRow}
                onPress={() => toggleService(service.id)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
              >
                <View style={[styles.checkbox, checked && styles.checkboxOn]}>
                  {checked && <Feather name="check" size={fontSizes.md} color={colors.background} />}
                </View>
                <Text style={styles.serviceName} numberOfLines={1}>
                  {service.name}
                </Text>
                <Text style={styles.serviceMeta}>{serviceMeta(service.durationMin)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {hoursUnavailable ? (
          <GermanErrorBanner
            visible
            message={t('teamHoursUnavailable')}
            actionLabel={t('appointmentsRetry')}
            onAction={loadHours}
          />
        ) : (
          <Text style={styles.hoursNote}>{t('teamHoursNote')}</Text>
        )}
      </ScrollView>

      <View style={styles.footer}>
        <PrimaryButton
          label={t('teamSaveButton')}
          onPress={handleSave}
          loading={submitting}
          disabled={submitting || hoursUnavailable}
        />
      </View>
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
  headerTitle: { flex: 1, textAlign: 'center', fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  avatarRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.lg },

  field: { marginBottom: spacing.lg },
  label: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textPrimary, marginBottom: spacing.xs },
  input: {
    height: layout.inputHeight,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.surface,
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.body,
    fontSize: fontSizes.md,
    color: colors.textPrimary,
  },
  inputError: { borderColor: colors.error },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, marginTop: spacing.xs },
  errorText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.error, flex: 1 },

  consentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: spacing.sm },
  checkbox: {
    width: spacing.lg,
    height: spacing.lg,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.unit + spacing.unit,
    borderColor: colors.textMuted3,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: colors.coral, borderColor: colors.coral },
  consentText: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.sm, lineHeight: fontSizes.sm + spacing.xs, color: colors.textPrimary },

  sectionHeading: { fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.primary, marginBottom: spacing.sm },
  serviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.inputHeight + spacing.xxs,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.border,
    backgroundColor: colors.surfaceCard,
    marginBottom: spacing.xs,
  },
  serviceName: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textPrimary },
  serviceMeta: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  hoursNote: { fontFamily: fonts.body, fontSize: fontSizes.sm, lineHeight: fontSizes.sm + spacing.xs, color: colors.textSecondary },

  footer: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
});
