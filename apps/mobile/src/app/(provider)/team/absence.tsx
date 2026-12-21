// apps/mobile/src/app/(provider)/team/absence.tsx
// 1.0.7 M1 — Owner team. Screen 8: add an absence (full days) for one team member;
// a whole-salon closure opens the provider-wide block screen instead. Conflicts are
// surfaced and existing absences can be removed.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, layout } from '../../../theme';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { DateTimePickerModal } from '@/components/DateTimePickerModal';
import { useLanguage } from '@/contexts/LanguageContext';
import { createAbsence, deleteAbsence, listStaff } from '@/services/teamService';
import { parseTeamError } from '@/utils/teamErrors';
import { formatAbsenceRange } from '@/utils/teamFormat';
import { fillTemplate } from '@/utils/teamOwner';
import { todayIso } from '@/utils/teamOwnerData';
import type { AbsenceReason, Staff, StaffBookingSummary } from '@/types/team';
import { useHardwareBack } from '@/hooks/useHardwareBack';

const REASONS: AbsenceReason[] = ['Urlaub', 'Krank', 'Sonstiges'];

const toIso = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

const toDisplay = (date: Date): string =>
  `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}`;

const parseIsoToDate = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

export default function OwnerTeamAbsenceScreen() {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const { staffId } = useLocalSearchParams<{ staffId?: string }>();
  const locale = lang === 'en' ? 'en-US' : 'de-DE';

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToTeam = () => {
    router.replace('/(provider)/team');
  };
  useHardwareBack(goBackToTeam);

  const [staff, setStaff] = useState<Staff[]>([]);
  const [who, setWho] = useState<string>(staffId || '');
  const [startDate, setStartDate] = useState<Date>(parseIsoToDate(todayIso()));
  const [endDate, setEndDate] = useState<Date>(parseIsoToDate(todayIso()));
  const [reason, setReason] = useState<AbsenceReason>('Urlaub');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<StaffBookingSummary[]>([]);
  const [conflictsSeen, setConflictsSeen] = useState(false);
  const [rangeError, setRangeError] = useState(false);
  const [listError, setListError] = useState(false);
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const [pickerState, setPickerState] = useState<{ visible: boolean; field: 'start' | 'end' }>({
    visible: false,
    field: 'start',
  });

  // Monotonic request id: a stale response must never overwrite a newer list.
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      setListError(false);
      const list = await listStaff();
      if (seq !== loadSeq.current) return;
      setStaff(Array.isArray(list) ? list : []);
    } catch {
      if (seq !== loadSeq.current) return;
      // A failed list load is its own, retryable error — never a save error.
      setListError(true);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const selectedStaff = useMemo(
    () => staff.find((s) => s.id === who) ?? null,
    [who, staff],
  );

  const note = useMemo(
    () => fillTemplate(t('teamAbsenceNoteStaff'), { name: selectedStaff?.displayName ?? '' }),
    [selectedStaff, t],
  );

  const conflictSummary = useMemo(() => {
    if (!conflictsSeen) return '';
    if (conflicts.length === 0) return t('teamAbsenceNoConflict');
    return conflicts.length === 1
      ? t('teamAbsenceConflictOne')
      : fillTemplate(t('teamAbsenceConflictMany'), { n: conflicts.length });
  }, [conflicts, conflictsSeen, t]);

  const openPicker = (field: 'start' | 'end') => setPickerState({ visible: true, field });

  const handlePickerConfirm = (selected: Date) => {
    if (pickerState.field === 'start') setStartDate(selected);
    else setEndDate(selected);
    setRangeError(false);
    setPickerState((prev) => ({ ...prev, visible: false }));
  };

  const handleSave = async () => {
    const startIso = toIso(startDate);
    const endIso = toIso(endDate);
    if (endIso < startIso) {
      setRangeError(true);
      return;
    }
    setRangeError(false);

    setSaving(true);
    setErrorVisible(false);
    setConflicts([]);
    setConflictsSeen(false);

    try {
      const input = { startDate: startIso, endDate: endIso, reason };
      const result = await createAbsence(who, input);
      setConflicts(result.conflicts ?? []);
      setConflictsSeen(true);
      // The POST succeeded on its own: reset the draft so the same absence
      // cannot be submitted twice. The form is locked while `saving`, so no
      // new draft can be lost by this reset.
      setStartDate(parseIsoToDate(todayIso()));
      setEndDate(parseIsoToDate(todayIso()));
      setReason('Urlaub');
      // Keep `saving` true until the refresh settles too: a second save cannot
      // race it, and a refresh-only failure shows its own `listError` + retry,
      // never a save error.
      await load();
    } catch (err) {
      // A POST failure skips the refresh (as before).
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (memberId: string, blockId: string) => {
    try {
      setDeletingId(blockId);
      setErrorVisible(false);
      await deleteAbsence(memberId, blockId);
      await load();
    } catch (err) {
      const parsed = parseTeamError(err);
      setErrorMessage(parsed.message);
      setErrorVisible(true);
    } finally {
      setDeletingId(null);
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
        <Text style={styles.headerTitle}>{t('teamAbsenceTitle')}</Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false}>
        <GermanErrorBanner
          visible={errorVisible}
          message={errorMessage}
          onDismiss={() => setErrorVisible(false)}
        />

        {listError && (
          <GermanErrorBanner
            visible
            message={t('teamAbsenceListError')}
            actionLabel={t('appointmentsRetry')}
            onAction={load}
          />
        )}

        {/* For whom */}
        <Text style={styles.sectionHeading}>{t('teamAbsenceWhoHeading')}</Text>
        <View style={styles.chipWrap} accessibilityRole="radiogroup">
          {/* Whole-salon closure is a provider-wide block, not one absence per person. */}
          <TouchableOpacity
            style={[styles.chip, saving && styles.disabled]}
            onPress={() => router.push('/(provider)/block-time')}
            disabled={saving}
            accessibilityRole="button"
            accessibilityState={{ disabled: saving }}
          >
            <Text style={styles.chipText}>{t('teamAbsenceWholeSalon')}</Text>
          </TouchableOpacity>
          {staff.map((s) => {
            const checked = who === s.id;
            return (
              <TouchableOpacity
                key={s.id}
                style={[styles.chip, checked && styles.chipOn, saving && styles.disabled]}
                onPress={() => setWho(s.id)}
                disabled={saving}
                accessibilityRole="radio"
                accessibilityState={{ checked, selected: checked, disabled: saving }}
              >
                <Text style={[styles.chipText, checked && styles.chipTextOn]}>{s.displayName}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Dates (full days) */}
        <View style={styles.dateRow}>
          <View style={styles.dateField}>
            <Text style={styles.label}>{t('teamAbsenceFrom')}</Text>
            <TouchableOpacity
              style={[styles.dateInput, rangeError && styles.inputError, saving && styles.disabled]}
              onPress={() => openPicker('start')}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ disabled: saving }}
            >
              <Text style={styles.dateValue}>{toDisplay(startDate)}</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.dateField}>
            <Text style={styles.label}>{t('teamAbsenceTo')}</Text>
            <TouchableOpacity
              style={[styles.dateInput, rangeError && styles.inputError, saving && styles.disabled]}
              onPress={() => openPicker('end')}
              disabled={saving}
              accessibilityRole="button"
              accessibilityState={{ disabled: saving }}
            >
              <Text style={styles.dateValue}>{toDisplay(endDate)}</Text>
            </TouchableOpacity>
          </View>
        </View>
        {rangeError && (
          <View style={styles.errorRow}>
            <Feather name="alert-circle" size={fontSizes.md} color={colors.error} />
            <Text style={styles.errorText}>{t('teamAbsenceRangeError')}</Text>
          </View>
        )}

        {/* Reason */}
        <Text style={styles.sectionHeading}>{t('teamAbsenceReasonHeading')}</Text>
        <View style={styles.chipWrap} accessibilityRole="radiogroup">
          {REASONS.map((option) => {
            const checked = reason === option;
            return (
              <TouchableOpacity
                key={option}
                style={[styles.chip, checked && styles.chipOn, saving && styles.disabled]}
                onPress={() => setReason(option)}
                disabled={saving}
                accessibilityRole="radio"
                accessibilityState={{ checked, selected: checked, disabled: saving }}
              >
                <Text style={[styles.chipText, checked && styles.chipTextOn]}>{option}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Note + conflict summary */}
        <View style={styles.warningCard}>
          <Feather name="alert-circle" size={fontSizes.xl} color={colors.warningIcon} />
          <Text style={styles.warningText}>
            {note}
            {conflictSummary ? ` ${conflictSummary}` : ''}
          </Text>
        </View>

        {/* Conflicts returned by the backend */}
        {conflictsSeen && conflicts.length > 0 && (
          <View style={styles.conflictBlock}>
            <Text style={styles.conflictHeading}>{t('teamAbsenceConflictHeading')}</Text>
            {conflicts.map((booking) => (
              <View key={booking.id} style={styles.bookingRow}>
                <Text style={styles.bookingWhen}>
                  {booking.date}, {booking.time}
                </Text>
                <Text style={styles.bookingWhat} numberOfLines={1}>
                  {[booking.clientDisplayName, booking.services.join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
            ))}
            <Text style={styles.conflictKeep}>{t('teamAbsenceConflictKeep')}</Text>
          </View>
        )}

        {/* Existing absences for the selected person */}
        {selectedStaff && selectedStaff.absences.length > 0 && (
          <View style={styles.existingBlock}>
            <Text style={styles.sectionHeading}>{t('teamAbsenceExistingHeading')}</Text>
            {selectedStaff.absences.map((absence) => (
              <View key={absence.id} style={styles.existingRow}>
                <View style={styles.existingBody}>
                  <Text style={styles.existingRange}>
                    {formatAbsenceRange(
                      { startDate: absence.startDate, endDate: absence.endDate },
                      lang,
                    )}
                  </Text>
                  <Text style={styles.existingReason}>{absence.reason}</Text>
                </View>
                <TouchableOpacity
                  style={styles.deleteButton}
                  onPress={() => handleDelete(selectedStaff.id, absence.id)}
                  disabled={deletingId === absence.id}
                  accessibilityRole="button"
                >
                  {deletingId === absence.id ? (
                    <ActivityIndicator size="small" color={colors.error} />
                  ) : (
                    <Text style={styles.deleteText}>{t('teamAbsenceDelete')}</Text>
                  )}
                </TouchableOpacity>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <DateTimePickerModal
        visible={pickerState.visible}
        mode="date"
        value={pickerState.field === 'start' ? startDate : endDate}
        locale={locale}
        cancelLabel={t('cancel')}
        confirmLabel={t('done')}
        onConfirm={handlePickerConfirm}
        onCancel={() => setPickerState((prev) => ({ ...prev, visible: false }))}
      />

      <View style={styles.footer}>
        <PrimaryButton
          label={t('teamAbsenceSave')}
          onPress={handleSave}
          loading={saving}
          disabled={saving}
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
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  sectionHeading: {
    fontFamily: fonts.heading,
    fontSize: fontSizes.lg,
    color: colors.primary,
    marginBottom: spacing.sm,
  },

  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg },
  chip: {
    minHeight: layout.iconButton + spacing.xxs,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.pill,
    borderWidth: spacing.unit,
    borderColor: colors.textMuted3,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.primary },
  chipTextOn: { color: colors.background },
  disabled: { opacity: 0.6 },

  dateRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.lg },
  dateField: { flex: 1 },
  label: {
    fontFamily: fonts.bodyMedium,
    fontSize: fontSizes.sm,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  dateInput: {
    height: layout.inputHeight,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
  },
  inputError: { borderColor: colors.error },
  dateValue: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textPrimary },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, marginTop: -spacing.sm, marginBottom: spacing.lg },
  errorText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.error, flex: 1 },

  warningCard: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.orangeLight,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.lg,
  },
  warningText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: fontSizes.sm + spacing.xs,
    color: colors.textPrimary,
  },

  conflictBlock: { marginBottom: spacing.lg },
  conflictHeading: {
    fontFamily: fonts.bodyBold,
    fontSize: fontSizes.md,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
  },
  bookingRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  bookingWhen: { width: spacing.xxxxxl + spacing.sm, fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textPrimary },
  bookingWhat: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  conflictKeep: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },

  existingBlock: { marginBottom: spacing.lg },
  existingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  existingBody: { flex: 1, gap: spacing.xxxs },
  existingRange: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textPrimary },
  existingReason: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  deleteButton: { minHeight: layout.iconButton, minWidth: layout.iconButton, alignItems: 'center', justifyContent: 'center' },
  deleteText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.error },

  footer: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
});
