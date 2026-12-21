// apps/mobile/src/app/(provider)/team/[id].tsx
// 1.0.7 M1 — Owner team. Screen 6: edit a team member (services, 7-day hours,
// bookable switch, remove). Screen 7 (remove dialog) lives inline here.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Switch,
  Modal,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { DateTimePickerModal } from '@/components/DateTimePickerModal';
import { InitialsAvatar } from '../../../components/team/owner/InitialsAvatar';
import { useLanguage } from '@/contexts/LanguageContext';
import { listStaff, updateStaff, deleteStaff } from '@/services/teamService';
import { parseTeamError } from '@/utils/teamErrors';
import { formatShortDate } from '@/utils/teamFormat';
import {
  buildUpdateStaffPayload,
  emailCopyCase,
  fillTemplate,
  hasErrors,
  isScheduleWithinSalonHours,
  nextConsentOnEmailChange,
  validateStaffForm,
  weeklyHoursSummary,
  type StaffEditValues,
  type StaffFormErrors,
} from '@/utils/teamOwner';
import {
  loadProviderServices,
  loadSalonSchedule,
  type ProviderServiceLite,
} from '@/utils/teamOwnerData';
import type { Staff, StaffBookingSummary, StaffScheduleDay, StaffScheduleDayInput } from '@/types/team';
import { useHardwareBack } from '@/hooks/useHardwareBack';

const UI_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const toInputDays = (schedule: StaffScheduleDay[]): StaffScheduleDayInput[] => {
  const byDay = new Map<number, StaffScheduleDay>();
  for (const day of schedule) byDay.set(day.dayOfWeek, day);
  const result: StaffScheduleDayInput[] = [];
  for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek += 1) {
    const day = byDay.get(dayOfWeek);
    const isOpen = Boolean(day?.isOpen);
    result.push(
      isOpen
        ? {
            dayOfWeek,
            isOpen: true,
            openTime: day?.openTime ?? undefined,
            closeTime: day?.closeTime ?? undefined,
          }
        : { dayOfWeek, isOpen: false },
    );
  }
  return result;
};

export default function OwnerTeamEditScreen() {
  const router = useRouter();
  const { t, lang } = useLanguage();

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToTeam = () => {
    router.replace('/(provider)/team');
  };
  useHardwareBack(goBackToTeam);

  const { id } = useLocalSearchParams<{ id: string }>();
  const locale = lang === 'en' ? 'en-US' : 'de-DE';

  const [member, setMember] = useState<Staff | null>(null);
  const [services, setServices] = useState<ProviderServiceLite[]>([]);
  const [salonSchedule, setSalonSchedule] = useState<StaffScheduleDay[]>([]);
  const [hoursUnavailable, setHoursUnavailable] = useState(false);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [emailConsent, setEmailConsent] = useState(false);
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>([]);
  const [schedule, setSchedule] = useState<StaffScheduleDayInput[]>([]);
  const [isBookable, setIsBookable] = useState(true);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<StaffFormErrors>({});
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const [pickerState, setPickerState] = useState<{
    visible: boolean;
    dayOfWeek: number;
    field: 'openTime' | 'closeTime';
  }>({ visible: false, dayOfWeek: -1, field: 'openTime' });

  const [removeVisible, setRemoveVisible] = useState(false);
  const [removeConfirmVisible, setRemoveConfirmVisible] = useState(false);
  const [removeBookings, setRemoveBookings] = useState<StaffBookingSummary[]>([]);
  const [removing, setRemoving] = useState(false);

  const dayNames = [
    t('availabilityDaySun'),
    t('availabilityDayMon'),
    t('availabilityDayTue'),
    t('availabilityDayWed'),
    t('availabilityDayThu'),
    t('availabilityDayFri'),
    t('availabilityDaySat'),
  ];

  const loadHours = useCallback(async () => {
    try {
      setHoursUnavailable(false);
      const salon = await loadSalonSchedule();
      setSalonSchedule(salon);
    } catch {
      // A failed hours load must not look like "salon closed" ([] days).
      setHoursUnavailable(true);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setErrorVisible(false);
      const [staffList, serviceList] = await Promise.all([
        listStaff(),
        loadProviderServices().catch(() => [] as ProviderServiceLite[]),
      ]);
      const found = (Array.isArray(staffList) ? staffList : []).find((s) => s.id === id) ?? null;
      if (!found) {
        const parsed = { message: t('errorUnknown') };
        setErrorMessage(parsed.message);
        setErrorVisible(true);
        return;
      }
      setMember(found);
      setServices(serviceList);
      setDisplayName(found.displayName);
      setEmail(found.email ?? '');
      setEmailConsent(false);
      setSelectedServiceIds(found.services.map((svc) => svc.id));
      setSchedule(toInputDays(found.schedule));
      setIsBookable(found.isBookable);
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  useEffect(() => {
    load();
    loadHours();
  }, [load, loadHours]);

  const salonDayOf = useCallback(
    (dayOfWeek: number) => salonSchedule.find((d) => d.dayOfWeek === dayOfWeek),
    [salonSchedule],
  );

  const updateDay = (dayOfWeek: number, patch: Partial<StaffScheduleDayInput>) => {
    setSchedule((prev) =>
      prev.map((day) => (day.dayOfWeek === dayOfWeek ? { ...day, ...patch } : day)),
    );
  };

  const toggleDay = (dayOfWeek: number) => {
    const salonDay = salonDayOf(dayOfWeek);
    if (!salonDay?.isOpen) return;
    setSchedule((prev) =>
      prev.map((day) => {
        if (day.dayOfWeek !== dayOfWeek) return day;
        const nextOpen = !day.isOpen;
        if (nextOpen) {
          return {
            dayOfWeek,
            isOpen: true,
            openTime: day.openTime ?? salonDay.openTime ?? undefined,
            closeTime: day.closeTime ?? salonDay.closeTime ?? undefined,
          };
        }
        return { dayOfWeek, isOpen: false };
      }),
    );
  };

  const openTimePicker = (dayOfWeek: number, field: 'openTime' | 'closeTime') => {
    setPickerState({ visible: true, dayOfWeek, field });
  };

  const getPickerValue = (): Date => {
    const day = schedule.find((d) => d.dayOfWeek === pickerState.dayOfWeek);
    const timeStr = (day && day[pickerState.field]) || '09:00';
    const [hours, minutes] = timeStr.split(':').map(Number);
    const d = new Date();
    d.setHours(hours || 0, minutes || 0, 0, 0);
    return d;
  };

  const handlePickerConfirm = (selectedDate: Date) => {
    const hours = String(selectedDate.getHours()).padStart(2, '0');
    const minutes = String(selectedDate.getMinutes()).padStart(2, '0');
    const time = `${hours}:${minutes}`;
    updateDay(
      pickerState.dayOfWeek,
      pickerState.field === 'openTime' ? { openTime: time } : { closeTime: time },
    );
    setPickerState((prev) => ({ ...prev, visible: false }));
  };

  const toggleService = (serviceId: string) => {
    setSelectedServiceIds((prev) =>
      prev.includes(serviceId) ? prev.filter((s) => s !== serviceId) : [...prev, serviceId],
    );
  };

  const serviceMeta = (durationMin: number): string => {
    const hours = Math.floor(durationMin / 60);
    const minutes = durationMin % 60;
    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours} ${t('appointmentsHours')}`);
    if (minutes > 0) parts.push(`${minutes} ${t('appointmentsMinutes')}`);
    return parts.join(' ');
  };

  const isOwner = Boolean(member?.isOwner);

  const emailCycle = useMemo(
    () =>
      emailCopyCase({
        isNew: false,
        originalEmail: member?.email ?? null,
        originalStatus: member?.emailStatus ?? 'none',
        nextEmail: email,
      }),
    [member?.email, member?.emailStatus, email],
  );

  const showEmail = !isOwner;
  const showConsent = !isOwner && email.trim().length > 0;

  const hoursWithinSalon = useMemo(
    () => isScheduleWithinSalonHours(schedule, salonSchedule),
    [schedule, salonSchedule],
  );

  const salonSummary = useMemo(
    () => weeklyHoursSummary(salonSchedule, lang),
    [salonSchedule, lang],
  );

  const handleSave = async () => {
    if (!member) return;
    const values: StaffEditValues = {
      displayName,
      email,
      emailConsent,
      serviceIds: selectedServiceIds,
      isOwner,
      schedule,
      isBookable,
    };
    const nextErrors = validateStaffForm(values, {
      isNew: false,
      isOwner,
      originalEmail: member.email,
      originalEmailStatus: member.emailStatus,
    });
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;
    // Without the salon hours we cannot validate them; the day rows are hidden,
    // so the schedule is unchanged and no `schedule` is sent.
    if (!hoursUnavailable && !hoursWithinSalon) {
      // Never fail silently: tell the owner why saving is blocked.
      setErrorMessage(t('teamHoursError'));
      setErrorVisible(true);
      return;
    }

    try {
      setSubmitting(true);
      setErrorVisible(false);
      const payload = buildUpdateStaffPayload(member, values);
      await updateStaff(member.id, payload);
      router.replace('/(provider)/team');
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setSubmitting(false);
    }
  };

  // Screen 7: one tap only opens the confirm dialog; the delete runs on confirm.
  const handleRemove = () => {
    if (!member) return;
    setRemoveConfirmVisible(true);
  };

  const confirmRemove = async () => {
    if (!member) return;
    setRemoveConfirmVisible(false);
    try {
      setRemoving(true);
      setErrorVisible(false);
      await deleteStaff(member.id);
      router.replace('/(provider)/team');
    } catch (err) {
      const parsed = parseTeamError(err);
      if (parsed.code === 'STAFF_HAS_FUTURE_BOOKINGS') {
        setRemoveBookings(parsed.bookings ?? []);
        setRemoveVisible(true);
      } else {
        setErrorMessage(parsed.message);
        setErrorVisible(true);
      }
    } finally {
      setRemoving(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </View>
    );
  }

  const removeCount = removeBookings.length;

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
          {t('teamEditTitle')}
        </Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false}>
        <GermanErrorBanner
          visible={errorVisible}
          message={errorMessage}
          onDismiss={() => setErrorVisible(false)}
        />

        {/* Avatar (no photo upload exists yet) */}
        <View style={styles.avatarRow}>
          <InitialsAvatar name={displayName || member?.displayName || ''} size={layout.avatarMd} />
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
        {showEmail && (
          <View style={styles.field}>
            <Text style={styles.label}>{t('teamFieldEmail')}</Text>
            <TextInput
              style={[styles.input, errors.email && styles.inputError]}
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                setEmailConsent((prev) => nextConsentOnEmailChange(email, text, prev));
                if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                if (errors.emailConsent) setErrors((prev) => ({ ...prev, emailConsent: undefined }));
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

            {email.trim().length > 0 && (
              <View style={styles.infoBox}>
                <Feather name="mail" size={fontSizes.lg} color={colors.teal} />
                <Text style={styles.infoBoxText}>
                  {fillTemplate(t('teamEmailInfoBox'), { name: displayName || member?.displayName || '' })}
                </Text>
              </View>
            )}
          </View>
        )}

        {/* GDPR consent / reactivate — required for a new or changed e-mail */}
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
                {emailConsent && <Feather name="check" size={fontSizes.md} color={colors.background} />}
              </View>
              <Text style={styles.consentText}>
                {emailCycle === 'reactivate'
                  ? t('teamEmailReactivate')
                  : fillTemplate(t('teamConsentEdit'), { name: displayName || member?.displayName || '' })}
              </Text>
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
          <Text style={styles.sectionHeading}>
            {fillTemplate(t('teamServicesHeadingEdit'), { name: displayName || member?.displayName || '' })}
          </Text>
          <Text style={styles.sectionHint}>
            {fillTemplate(t('teamServicesHintEdit'), { name: displayName || member?.displayName || '' })}
          </Text>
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
                onPress={() => {
                  toggleService(service.id);
                  if (errors.serviceIds) setErrors((prev) => ({ ...prev, serviceIds: undefined }));
                }}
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

        {/* Working hours */}
        <View style={styles.field}>
          <Text style={styles.sectionHeading}>{t('teamHoursHeading')}</Text>
          <Text style={styles.sectionHint}>
            {fillTemplate(t('teamHoursHint'), { summary: salonSummary })}
          </Text>
          {!hoursUnavailable && !hoursWithinSalon && (
            <View style={styles.errorRow}>
              <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
              <Text style={styles.errorText}>{t('teamHoursError')}</Text>
            </View>
          )}

          {hoursUnavailable ? (
            <GermanErrorBanner
              visible
              message={t('teamHoursUnavailable')}
              actionLabel={t('appointmentsRetry')}
              onAction={loadHours}
            />
          ) : (
            UI_DAY_ORDER.map((dayOfWeek) => {
            const salonDay = salonDayOf(dayOfWeek);
            const salonOpen = Boolean(salonDay?.isOpen);
            const day = schedule.find((d) => d.dayOfWeek === dayOfWeek);
            const open = Boolean(day?.isOpen) && salonOpen;

            return (
              <View key={dayOfWeek} style={styles.dayRow}>
                <Switch
                  value={open}
                  onValueChange={() => toggleDay(dayOfWeek)}
                  disabled={!salonOpen}
                  trackColor={{ false: colors.borderStrong, true: colors.green }}
                  thumbColor={colors.background}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: open, disabled: !salonOpen }}
                  accessibilityLabel={dayNames[dayOfWeek]}
                />
                <Text style={styles.dayName}>{dayNames[dayOfWeek]}</Text>

                {!salonOpen ? (
                  <Text style={styles.dayOffText}>{t('teamHoursClosedDay')}</Text>
                ) : !open ? (
                  <Text style={styles.dayOffText}>{t('teamHoursFree')}</Text>
                ) : (
                  <View style={styles.dayTimes}>
                    <TouchableOpacity
                      style={styles.timeButton}
                      onPress={() => openTimePicker(dayOfWeek, 'openTime')}
                      accessibilityRole="button"
                    >
                      <Text style={styles.timeButtonText}>{day?.openTime ?? salonDay?.openTime}</Text>
                    </TouchableOpacity>
                    <Text style={styles.timeSeparator}>–</Text>
                    <TouchableOpacity
                      style={styles.timeButton}
                      onPress={() => openTimePicker(dayOfWeek, 'closeTime')}
                      accessibilityRole="button"
                    >
                      <Text style={styles.timeButtonText}>{day?.closeTime ?? salonDay?.closeTime}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })
          )}

          <TouchableOpacity
            style={styles.absenceRow}
            onPress={() => router.push(`/(provider)/team/absence?staffId=${member?.id ?? ''}`)}
            accessibilityRole="button"
          >
            <Feather name="sun" size={fontSizes.xl} color={colors.primary} />
            <Text style={styles.absenceRowText}>{t('teamAbsenceRow')}</Text>
            <Feather name="chevron-right" size={fontSizes.lg} color={colors.primary} />
          </TouchableOpacity>
        </View>

        {/* Bookable */}
        <View style={styles.bookableCard}>
          <View style={styles.bookableTextWrap}>
            <Text style={styles.bookableTitle}>{t('teamBookableTitle')}</Text>
            <Text style={styles.bookableHint}>
              {fillTemplate(t('teamBookableHint'), { name: displayName || member?.displayName || '' })}
            </Text>
          </View>
          <Switch
            value={isBookable}
            onValueChange={setIsBookable}
            trackColor={{ false: colors.borderStrong, true: colors.green }}
            thumbColor={colors.background}
            accessibilityRole="switch"
            accessibilityState={{ checked: isBookable }}
            accessibilityLabel={t('teamBookableTitle')}
          />
        </View>

        {/* Upcoming-bookings warning (no "Neu zuordnen" — reassign is M2) */}
        {!isBookable && (member?.upcomingBookingCount ?? 0) > 0 && (
          <View style={styles.warningCard}>
            <Feather name="alert-circle" size={fontSizes.xl} color={colors.warningIcon} />
            <Text style={styles.warningText}>
              {fillTemplate(t('teamUpcomingWarning'), {
                name: displayName || member?.displayName || '',
                n: member?.upcomingBookingCount ?? 0,
              })}
            </Text>
          </View>
        )}

        <TouchableOpacity
          style={styles.removeRow}
          onPress={handleRemove}
          disabled={removing}
          accessibilityRole="button"
        >
          {removing ? (
            <ActivityIndicator size="small" color={colors.error} />
          ) : (
            <Text style={styles.removeRowText}>{t('teamRemoveMember')}</Text>
          )}
        </TouchableOpacity>
      </ScrollView>

      <DateTimePickerModal
        visible={pickerState.visible}
        mode="time"
        value={getPickerValue()}
        locale={locale}
        cancelLabel={t('cancel')}
        confirmLabel={t('done')}
        onConfirm={handlePickerConfirm}
        onCancel={() => setPickerState((prev) => ({ ...prev, visible: false }))}
      />

      {/* Screen 7 (step 1): confirm before anything is deleted */}
      <Modal
        visible={removeConfirmVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRemoveConfirmVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard} accessibilityRole="none">
            <Text style={styles.modalTitle}>
              {fillTemplate(t('teamRemoveTitle'), { name: member?.displayName ?? '' })}
            </Text>
            <Text style={styles.modalBody}>
              {fillTemplate(t('teamRemoveConfirmBody'), { name: member?.displayName ?? '' })}
            </Text>
            <PrimaryButton
              label={t('remove')}
              onPress={confirmRemove}
              loading={removing}
            />
            <TouchableOpacity
              style={styles.modalCancel}
              onPress={() => setRemoveConfirmVisible(false)}
              accessibilityRole="button"
            >
              <Text style={styles.modalCancelText}>{t('teamRemoveCancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Screen 7 (step 2): bookings list shown only when removal is blocked */}
      <Modal
        visible={removeVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRemoveVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard} accessibilityRole="none">
            <Text style={styles.modalTitle}>
              {fillTemplate(t('teamRemoveTitle'), { name: member?.displayName ?? '' })}
            </Text>
            <Text style={styles.modalBody}>
              {fillTemplate(t('teamRemoveBody'), {
                name: member?.displayName ?? '',
                n: removeCount,
              })}
            </Text>

            {removeBookings.map((booking) => (
              <View key={booking.id} style={styles.bookingRow}>
                <Text style={styles.bookingWhen}>
                  {formatShortDate(booking.date, lang)}, {booking.time}
                </Text>
                <Text style={styles.bookingWhat} numberOfLines={1}>
                  {[booking.clientDisplayName, booking.services.join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
            ))}

            <Text style={styles.modalNote}>{t('teamRemoveNote')}</Text>

            <TouchableOpacity
              style={styles.modalCancel}
              onPress={() => setRemoveVisible(false)}
              accessibilityRole="button"
            >
              <Text style={styles.modalCancelText}>{t('teamRemoveCancel')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <View style={styles.footer}>
        <PrimaryButton
          label={t('teamSaveEdit')}
          onPress={handleSave}
          loading={submitting}
          disabled={submitting}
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
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.heading,
    fontSize: fontSizes.xl,
    color: colors.primary,
  },
  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  avatarRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.lg },

  field: { marginBottom: spacing.lg },
  label: {
    fontFamily: fonts.bodyMedium,
    fontSize: fontSizes.sm,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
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

  infoBox: {
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.sm,
    marginTop: spacing.sm,
    backgroundColor: colors.tealLight,
    borderRadius: borderRadius.sm,
  },
  infoBoxText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textPrimary,
  },

  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    marginBottom: spacing.md,
  },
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
  consentText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textPrimary,
  },

  sectionHeading: {
    fontFamily: fonts.heading,
    fontSize: fontSizes.lg,
    color: colors.primary,
    marginBottom: spacing.xs,
  },
  sectionHint: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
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

  dayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.inputHeight + spacing.xxs,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  dayName: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textPrimary, width: layout.avatarLg },
  dayOffText: { marginLeft: 'auto', fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textSecondary },
  dayTimes: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
  timeButton: {
    minHeight: layout.iconButton,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: spacing.xxxs,
  },
  timeButtonText: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textPrimary },
  timeSeparator: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textSecondary },

  absenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.inputHeight + spacing.xxs,
    marginTop: spacing.sm,
  },
  absenceRowText: { flex: 1, fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },

  bookableCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surfaceCard,
    borderRadius: borderRadius.md,
    marginBottom: spacing.sm,
    ...shadows.card,
  },
  bookableTextWrap: { flex: 1, gap: spacing.xxxs },
  bookableTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  bookableHint: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textSecondary,
  },

  warningCard: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.orangeLight,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  warningText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textPrimary,
  },

  removeRow: {
    height: layout.inputHeight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  removeRowText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.error },

  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: spacing.lg,
    backgroundColor: colors.overlay,
  },
  modalCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  modalTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary },
  modalBody: { fontFamily: fonts.body, fontSize: fontSizes.md, lineHeight: fontSizes.md + spacing.sm, color: colors.textPrimary },
  bookingRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  bookingWhen: { width: spacing.xxxxxl + spacing.sm, fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textPrimary },
  bookingWhat: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  modalNote: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textSecondary,
  },
  modalCancel: {
    height: layout.inputHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textSecondary },

  footer: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
});
