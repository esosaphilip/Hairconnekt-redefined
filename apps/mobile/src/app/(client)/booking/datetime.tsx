import React, { useState, useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, ScrollView, ActivityIndicator } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { mapHttpError } from '../../../utils/error-messages';
import { useLanguage } from '@/contexts/LanguageContext';
import { ApiError } from '@/services/apiClient';
import { getSlots } from '@/services/teamService';
import { buildBookingStepPath, shouldShowNextFreeDay } from '@/utils/teamClient';
import { useHardwareBack } from '@/hooks/useHardwareBack';

type BookingSlot = {
  time?: string | null;
  startTime?: string | null;
  available?: boolean | null;
  isAvailable?: boolean | null;
};

type SlotsResponse =
  | BookingSlot[]
  | {
      data?: BookingSlot[] | null;
      slots?: BookingSlot[] | null;
      nextAvailableDate?: string | null;
    };

const normalizeParam = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value[0] ?? '' : value ?? '';

const extractSlots = (payload: SlotsResponse): BookingSlot[] => {
  const rawSlots = Array.isArray(payload)
    ? payload
    : payload.slots ?? payload.data;

  if (!Array.isArray(rawSlots)) {
    return [];
  }

  return [...rawSlots].sort((a, b) =>
    String(a.time ?? a.startTime ?? '').localeCompare(
      String(b.time ?? b.startTime ?? ''),
    ),
  );
};

const isSlotAvailable = (slot: BookingSlot): boolean =>
  Boolean(slot.available ?? slot.isAvailable);

const getSlotTime = (slot: BookingSlot): string =>
  String(slot.time ?? slot.startTime ?? '');

type CalendarCell = React.ReactNode;

export default function ClientBookingDateTime() {
  const router = useRouter();
  const {
    providerId,
    selectedServiceIds,
    totalPrice,
    teamMode,
    totalSteps,
    staffId,
    staffName,
    serviceNames,
    totalDuration,
    refresh,
  } = useLocalSearchParams<{
    providerId: string;
    selectedServiceIds: string;
    totalPrice: string;
    teamMode: string;
    totalSteps: string;
    staffId: string;
    staffName: string;
    serviceNames: string;
    totalDuration: string;
    refresh: string;
  }>();
  const { t, lang } = useLanguage();
  const providerIdValue = normalizeParam(providerId);
  const selectedServiceIdsValue = normalizeParam(selectedServiceIds);
  const totalPriceValue = normalizeParam(totalPrice);
  const serviceNamesValue = normalizeParam(serviceNames);
  const totalDurationValue = normalizeParam(totalDuration);
  const staffIdValue = normalizeParam(staffId);
  const staffNameValue = normalizeParam(staffName);
  const teamModeValue = normalizeParam(teamMode) === '1';
  // BUG-113: a changing cache-buster re-runs the slot-load effect when returning with an unchanged
  // scope (same day, services and person), so the rejected slot is no longer shown as selected.
  const refreshValue = normalizeParam(refresh);

  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedTime, setSelectedTime] = useState<string>('');

  const [slots, setSlots] = useState<BookingSlot[]>([]);
  const [nextAvailableDate, setNextAvailableDate] = useState<string | null>(null);
  const [emptyDays, setEmptyDays] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [errorVisible, setErrorVisible] = useState(false);
  // Only the latest slots request may set slots, nextAvailableDate, the error state and loading.
  const slotsRequestIdRef = useRef(0);
  // A pending „Weiter" must not navigate or show an error once the scope or the step changed.
  const nextRequestIdRef = useRef(0);

  const serviceIds = useMemo(
    () => selectedServiceIdsValue.split(',').map((id) => id.trim()).filter(Boolean),
    [selectedServiceIdsValue],
  );

  // Spec 1.0.7 rule 4 — every slots request carries `serviceIds`; team bookings also carry `staffId`.
  const slotsOptions = useMemo(() => {
    const options: { serviceIds?: string[]; staffId?: string } = {};
    if (serviceIds.length > 0) options.serviceIds = serviceIds;
    if (teamModeValue && staffIdValue) options.staffId = staffIdValue;
    return options;
  }, [serviceIds, teamModeValue, staffIdValue]);

  // Changing the date, the time or the slots scope invalidates any pending „Weiter" check.
  useEffect(() => {
    nextRequestIdRef.current += 1;
  }, [slotsOptions, selectedDate, selectedTime]);

  // Team flow adds the person step (step 3) unless it was skipped (step 2). Classic stays 2 of 4.
  const stepNumber = teamModeValue ? (Number(normalizeParam(totalSteps)) >= 5 ? 3 : 2) : 2;
  const stepTotal = teamModeValue ? Math.max(Number(normalizeParam(totalSteps)) || 5, stepNumber) : 4;

  const availableSlots = useMemo(() => slots.filter((slot) => isSlotAvailable(slot)), [slots]);
  const showNextFreeDayButton = shouldShowNextFreeDay({
    availableSlotCount: availableSlots.length,
    nextAvailableDate,
    selectedDate,
  });

  const formatLongDate = (dateStr: string) => {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y || !m || !d) return '';
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(
      lang === 'en' ? 'en-US' : 'de-DE',
      { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' },
    );
  };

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

  const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
  const firstDayOfMonth = (year: number, month: number) => {
    let day = new Date(year, month, 1).getDay();
    return day === 0 ? 6 : day - 1;
  };

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth();

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const daysCount = daysInMonth(year, month);
  const firstDay = firstDayOfMonth(year, month);

  const isOnEarliestMonth = year === todayYear && month === todayMonth;
  const dayNames = lang === 'en' ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

  const handlePrevMonth = () => {
    if (isOnEarliestMonth) return;
    setCurrentMonth(new Date(year, month - 1, 1));
  };
  const handleNextMonth = () => setCurrentMonth(new Date(year, month + 1, 1));

  const formatOutputDate = (dateStr: string) => {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-');
    return `${d}.${m}.${y}`;
  };

  useEffect(() => {
    if (selectedDate && providerIdValue) {
      void fetchSlots(selectedDate);
    }
    // `slotsOptions` carries the scope (services + teamMode + staffId): changing the person or the
    // services reloads the slots for the same day instead of showing the previous person's slots.
    // `refreshValue` is the returning-from-details cache-buster (BUG-113).
  }, [selectedDate, providerIdValue, slotsOptions, refreshValue]);

  // Greyed "no free starts" days belong to the current scope (services + person), so switch scope clears them.
  useEffect(() => {
    setEmptyDays(new Set());
  }, [selectedServiceIdsValue, staffIdValue]);

  const fetchSlots = async (dateStr: string) => {
    const requestId = ++slotsRequestIdRef.current;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const requested = new Date(dateStr);
    requested.setHours(0, 0, 0, 0);

    if (requested < today) {
      setSlots([]);
      setNextAvailableDate(null);
      setIsLoading(false);
      return;
    }

    try {
      setIsLoading(true);
      setErrorVisible(false);
      setSelectedTime('');
      const payload = await getSlots(providerIdValue, dateStr, slotsOptions);
      if (requestId !== slotsRequestIdRef.current) return;
      const raw = extractSlots(payload);
      setSlots(raw);
      setNextAvailableDate(payload.nextAvailableDate ?? null);

      // "Days without free starts greyed" — remember the days we learned are empty.
      const hasFree = raw.some((slot) => isSlotAvailable(slot));
      setEmptyDays((previous) => {
        const updated = new Set(previous);
        if (hasFree) updated.delete(dateStr);
        else updated.add(dateStr);
        return updated;
      });
    } catch (error) {
      if (requestId !== slotsRequestIdRef.current) return;
      const status = error instanceof ApiError ? error.status : undefined;
      setErrorMessage(mapHttpError(status, error instanceof Error ? error.message : undefined, lang));
      setErrorVisible(true);
      setSlots([]);
      setNextAvailableDate(null);
    } finally {
      if (requestId === slotsRequestIdRef.current) setIsLoading(false);
    }
  };

  const handleNext = async () => {
    if (!selectedDate || !selectedTime) return;

    // „Ändern"/back, a new day/time or a new scope bumps this ref and cancels this check.
    const requestId = ++nextRequestIdRef.current;

    try {
      const payload = await getSlots(providerIdValue, selectedDate, slotsOptions);
      if (requestId !== nextRequestIdRef.current) return;
      const freshSlots = extractSlots(payload);

      const stillAvailable = freshSlots.find(
        (slot) => getSlotTime(slot) === selectedTime && isSlotAvailable(slot),
      );

      if (!stillAvailable) {
        setErrorMessage(
          'Dieser Zeitslot ist leider nicht mehr verfügbar. Bitte wähle eine andere Zeit.',
        );
        setErrorVisible(true);
        setSelectedTime('');
        await fetchSlots(selectedDate);
        return;
      }
    } catch (error) {
      if (requestId !== nextRequestIdRef.current) return;
      const status = error instanceof ApiError ? error.status : undefined;
      setErrorMessage(mapHttpError(status, error instanceof Error ? error.message : undefined, lang));
      setErrorVisible(true);
      return;
    }

    if (requestId !== nextRequestIdRef.current) return;

    router.push({
      pathname: '/(client)/booking/details',
      params: {
        providerId: providerIdValue,
        selectedServiceIds: selectedServiceIdsValue,
        totalPrice: totalPriceValue,
        date: selectedDate,
        time: selectedTime,
        ...(teamModeValue
          ? {
              teamMode: '1',
              totalSteps: String(stepTotal),
              staffId: staffIdValue,
              staffName: staffNameValue,
              serviceNames: serviceNamesValue,
              totalDuration: totalDurationValue,
            }
          : {}),
      },
    });
  };

  const jumpToNextFreeDay = () => {
    if (!nextAvailableDate) return;
    const [y, m] = nextAvailableDate.split('-').map(Number);
    if (y && m) setCurrentMonth(new Date(y, m - 1, 1));
    setSelectedTime('');
    setSelectedDate(nextAvailableDate);
  };

  // The booking screens are tab routes, so back() leaves the flow — go to the previous step explicitly.
  const goToStaffStep = () => {
    nextRequestIdRef.current += 1;
    router.push(
      buildBookingStepPath('staff', {
        providerId: providerIdValue,
        selectedServiceIds: selectedServiceIdsValue,
        totalPrice: totalPriceValue,
        totalSteps: stepTotal,
        serviceNames: serviceNamesValue,
        totalDuration: totalDurationValue,
        noneOffers: false,
      }) as any,
    );
  };

  const goToPreviousStep = () => {
    nextRequestIdRef.current += 1;
    // In the full team flow the previous step is the person step; otherwise it is the services step.
    if (teamModeValue && stepTotal >= 5) {
      goToStaffStep();
      return;
    }
    router.push(buildBookingStepPath('services', { providerId: providerIdValue }) as any);
  };

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  useHardwareBack(goToPreviousStep);

  const renderCalendarDays = () => {
    const blanks: CalendarCell[] = [];
    for (let i = 0; i < firstDay; i++) {
      blanks.push(<View key={`blank-${i}`} style={styles.calendarDay} />);
    }

    const days: CalendarCell[] = [];

    for (let d = 1; d <= daysCount; d++) {
      const cellDate = new Date(year, month, d);
      const isPast = cellDate < today;
      const dateStr = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const isSelected = selectedDate === dateStr;
      const isEmptyDay = teamModeValue && emptyDays.has(dateStr);

      days.push(
        <TouchableOpacity 
          key={d} 
          style={[styles.calendarDay, isSelected && styles.calendarDaySelected]}
          disabled={isPast}
          onPress={() => setSelectedDate(dateStr)}
          accessibilityRole="radio"
          accessibilityState={{ selected: isSelected, disabled: isPast }}
          accessibilityLabel={`${d}.${month + 1}.`}
        >
          <Text style={[styles.calendarDayText, isPast && styles.calendarDayPast, isEmptyDay && !isSelected && styles.calendarDayPast, isSelected && styles.calendarDayTextSelected]}>
            {d}
          </Text>
        </TouchableOpacity>
      );
    }

    const totalSlots = [...blanks, ...days];
    const rows: CalendarCell[][] = [];
    let cells: CalendarCell[] = [];

    totalSlots.forEach((row, i) => {
      cells.push(row);
      if ((i + 1) % 7 === 0 || i === totalSlots.length - 1) {
        if (i === totalSlots.length - 1) {
          while(cells.length < 7) {
            cells.push(<View key={`pad-${cells.length}`} style={styles.calendarDay} />);
          }
        }
        rows.push(cells);
        cells = [];
      }
    });

    return rows.map((d, i) => <View key={i} style={styles.calendarRow}>{d}</View>);
  };

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={goToPreviousStep}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xxl} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('bookingSelectDate')}</Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <View style={styles.stepIndicatorContainer}>
        <Text style={styles.stepText}>{t('bookingStep')} {stepNumber} {t('bookingOf')} {stepTotal}</Text>
        <View style={styles.stepBarRow}>
          {Array.from({ length: stepTotal }).map((_, index) => (
            <View
              key={index}
              style={[styles.stepSegment, index < stepNumber && styles.stepSegmentActive]}
            />
          ))}
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {teamModeValue && (
          <Text style={styles.screenTitle}>{t('teamClientDateTimeTitle')}</Text>
        )}

        {/* Screens 19 / 20 — who the booking is for */}
        {teamModeValue && (
          <View style={styles.personCard}>
            {staffIdValue ? (
              <View style={styles.personAvatar}>
                <Text style={styles.personAvatarInitial}>{staffNameValue.trim().charAt(0).toUpperCase() || '?'}</Text>
              </View>
            ) : (
              <View style={styles.personAvatarAny}>
                <Feather name="users" size={fontSizes.xl} color={colors.primary} />
              </View>
            )}
            <Text style={styles.personText}>
              <Text style={styles.personName}>
                {staffIdValue ? t('teamClientAtName').replace('{name}', staffNameValue) : t('teamClientNoPreference')}
              </Text>
              {staffIdValue
                ? ` · ${[serviceNamesValue, durationLabel].filter(Boolean).join(', ')}`
                : ` · ${t('teamClientNoPreferenceNote')}`}
            </Text>
            {stepTotal >= 5 && (
              <TouchableOpacity
                style={styles.personChange}
                onPress={goToStaffStep}
                accessibilityRole="button"
                accessibilityLabel={t('teamClientChange')}
              >
                <Text style={styles.personChangeText}>{t('teamClientChange')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Native Calendar Card */}
        <View style={styles.calendarCard}>
          <View style={styles.monthHeader}>
            <TouchableOpacity
              onPress={handlePrevMonth}
              style={[styles.monthButton, isOnEarliestMonth && styles.monthButtonDisabled]}
              accessibilityRole="button"
              accessibilityLabel={t('calendarPreviousMonth')}
              disabled={isOnEarliestMonth}
            >
              <Feather
                name="chevron-left"
                size={fontSizes.xl}
                color={isOnEarliestMonth ? colors.textTertiary : colors.textPrimary}
              />
            </TouchableOpacity>
            <Text style={styles.monthTitle}>
              {currentMonth.toLocaleDateString(lang === 'en' ? 'en-US' : 'de-DE', { month: 'long', year: 'numeric' })}
            </Text>
            <TouchableOpacity
              onPress={handleNextMonth}
              style={styles.monthButton}
              accessibilityRole="button"
              accessibilityLabel={t('calendarNextMonth')}
            >
              <Feather name="chevron-right" size={fontSizes.xl} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>
          
          <View style={styles.weekDaysRow}>
            {dayNames.map(d => <Text key={d} style={styles.weekDayText}>{d}</Text>)}
          </View>
          
          {renderCalendarDays()}
        </View>

        <GermanErrorBanner visible={errorVisible} message={errorMessage} />

        {/* Dynamic Time Slots Block */}
        {selectedDate && (
          <View style={styles.slotsSection}>
            <Text style={styles.slotsHeader}>
              {teamModeValue
                ? staffIdValue
                  ? t('teamClientSlotLabelPerson')
                      .replace('{name}', staffNameValue)
                      .replace('{date}', formatLongDate(selectedDate))
                  : t('teamClientSlotLabelAny').replace('{date}', formatLongDate(selectedDate))
                : t('bookingAvailableTimes')}
            </Text>

            {isLoading ? (
              <ActivityIndicator size="large" color={colors.coral} style={{ marginVertical: spacing.xl }} />
            ) : teamModeValue ? (
              availableSlots.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyCardTitle}>
                    {staffIdValue
                      ? t('teamClientEmptyPersonTitle').replace('{name}', staffNameValue)
                      : t('teamClientEmptyAnyTitle')}
                  </Text>
                  {nextAvailableDate ? (
                    <Text style={styles.emptyCardText}>
                      {t('teamClientEmptyText').replace('{label}', formatLongDate(nextAvailableDate))}
                    </Text>
                  ) : null}
                  {showNextFreeDayButton ? (
                    <TouchableOpacity
                      style={styles.jumpButton}
                      onPress={jumpToNextFreeDay}
                      accessibilityRole="button"
                      accessibilityLabel={t('teamClientNextFreeDay')}
                    >
                      <Text style={styles.jumpButtonText}>{t('teamClientNextFreeDay')}</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ) : (
                <View style={styles.slotsGrid}>
                  {availableSlots.map((slot, idx) => {
                    const time = getSlotTime(slot);
                    const active = selectedTime === time;
                    return (
                      <TouchableOpacity
                        key={idx}
                        style={[styles.slotButton, active && styles.slotButtonActive]}
                        onPress={() => setSelectedTime(time)}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={time}
                      >
                        <Text style={[styles.slotText, active && styles.slotTextActive]}>
                          {time}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )
            ) : slots.length === 0 ? (
              <Text style={styles.emptySlotsText}>{t('bookingNoSlots')}</Text>
            ) : (
              <View style={styles.slotsGrid}>
                {slots
                  .filter((slot) => isSlotAvailable(slot))
                  .map((slot, idx) => {
                  const time = getSlotTime(slot);
                  const active = selectedTime === time;
                  return (
                    <TouchableOpacity 
                      key={idx} 
                      style={[styles.slotButton, active && styles.slotButtonActive]}
                      onPress={() => setSelectedTime(time)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={time}
                    >
                      <Text style={[styles.slotText, active && styles.slotTextActive]}>
                        {time}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
          </View>
        )}
      </ScrollView>

      {/* Sticky Bottom Footer */}
      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <Text style={styles.footerDateText}>
            {selectedDate ? `${t('bookingSelectDate')}: ${formatOutputDate(selectedDate)}` : t('bookingChooseDate')}
          </Text>
          <Text style={styles.footerTimeText}>
            {selectedTime ? `${selectedTime}${t('timeSuffix')}` : ''}
          </Text>
        </View>
        <TouchableOpacity 
          style={[styles.nextButton, (!selectedDate || !selectedTime) && styles.nextButtonDisabled]} 
          onPress={handleNext}
          disabled={!selectedDate || !selectedTime}
        >
          <Text style={styles.nextButtonText}>{t('next')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, height: layout.headerHeight, borderBottomWidth: spacing.unit, borderBottomColor: colors.border },
  backButton: { width: layout.iconButton, alignItems: 'flex-start', justifyContent: 'center' },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.textPrimary },
  
  stepIndicatorContainer: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, backgroundColor: colors.surface },
  stepText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xs },
  stepBarRow: { flexDirection: 'row', gap: spacing.xxs },
  stepSegment: { flex: 1, height: spacing.xxs, backgroundColor: colors.border, borderRadius: borderRadius.xs },
  stepSegmentActive: { backgroundColor: colors.coral },

  screenTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary, marginBottom: spacing.md },
  personCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, backgroundColor: colors.primaryLight, borderRadius: borderRadius.md, marginBottom: spacing.lg },
  personAvatar: { width: layout.avatarSm, height: layout.avatarSm, borderRadius: borderRadius.full, backgroundColor: colors.tealLight, alignItems: 'center', justifyContent: 'center' },
  personAvatarInitial: { fontFamily: fonts.heading, fontWeight: '700', fontSize: fontSizes.md, color: colors.teal },
  personAvatarAny: { width: layout.avatarSm, height: layout.avatarSm, borderRadius: borderRadius.full, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  personText: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.sm, lineHeight: spacing.l, color: colors.textPrimary },
  personName: { fontFamily: fonts.bodyBold, color: colors.textPrimary },
  personChange: { minHeight: 44, justifyContent: 'center' },
  personChangeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.primary, textDecorationLine: 'underline' },
  
  scrollContent: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, paddingBottom: spacing.xxxxxxl },
  
  calendarCard: { backgroundColor: colors.surface, borderRadius: borderRadius.md, padding: spacing.md, marginBottom: spacing.lg, ...shadows.card },
  monthHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md },
  monthTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  monthButton: { padding: spacing.xs },
  monthButtonDisabled: { opacity: 0.35 },
  weekDaysRow: { flexDirection: 'row', borderBottomWidth: spacing.unit, borderBottomColor: colors.border, paddingBottom: spacing.sm, marginBottom: spacing.sm },
  weekDayText: { flex: 1, textAlign: 'center', fontFamily: fonts.bodyMedium, fontSize: fontSizes.xs, color: colors.textTertiary },
  calendarRow: { flexDirection: 'row', marginBottom: spacing.xs },
  calendarDay: { flex: 1, aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  calendarDaySelected: { backgroundColor: colors.coral, borderRadius: borderRadius.pill },
  calendarDayText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textPrimary },
  calendarDayTextSelected: { color: colors.surface, fontFamily: fonts.bodyBold },
  calendarDayPast: { color: colors.textTertiary },
  
  slotsSection: { marginTop: spacing.sm },
  slotsHeader: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary, marginBottom: spacing.md },
  slotsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  slotButton: { width: '31%', paddingVertical: spacing.sm, backgroundColor: colors.surface, borderRadius: borderRadius.sm, borderWidth: spacing.unit, borderColor: colors.border, alignItems: 'center' },
  slotButtonActive: { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  slotText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  slotTextActive: { color: colors.primary },
  emptySlotsText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, fontStyle: 'italic' },

  emptyCard: { gap: spacing.sm, padding: spacing.md, backgroundColor: colors.surfaceCard, borderRadius: borderRadius.md, ...shadows.card },
  emptyCardTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  emptyCardText: { fontFamily: fonts.body, fontSize: fontSizes.sm, lineHeight: spacing.l, color: colors.textSecondary },
  jumpButton: { height: layout.inputHeight, borderRadius: borderRadius.md, borderWidth: spacing.unit, borderColor: colors.primary, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  jumpButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  
  footer: { position: 'absolute', bottom: spacing.none, left: spacing.none, right: spacing.none, backgroundColor: colors.surface, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderTopWidth: spacing.unit, borderTopColor: colors.border, paddingBottom: spacing.lg + spacing.xxs + spacing.xxxs, ...shadows.card },
  footerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  footerDateText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary },
  footerTimeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  nextButton: { backgroundColor: colors.coral, height: layout.inputHeight, borderRadius: borderRadius.md, alignItems: 'center', justifyContent: 'center' },
  nextButtonDisabled: { backgroundColor: colors.border },
  nextButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.surface },
});
