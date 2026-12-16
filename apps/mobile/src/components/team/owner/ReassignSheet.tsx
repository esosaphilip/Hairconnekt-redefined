// apps/mobile/src/components/team/owner/ReassignSheet.tsx
// 1.0.7 Salon — design screen 12 „Teammitglied ändern“.
// A bottom sheet listing the team members who can take this booking.
// Opened from the request detail (10, selection only) and the appointment detail (11, reassign).
import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Pressable,
  Modal,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, layout, shadows } from '../../../theme';
import { useLanguage } from '@/contexts/LanguageContext';

/** A member selectable in the sheet. */
export interface ReassignPerson {
  id: string;
  displayName: string;
  /** True when this member is the owner themselves ("du"). */
  isOwner?: boolean;
}

interface Props {
  visible: boolean;
  /** Client display name, shown in the header card. */
  clientName: string;
  /** Client first name used in the notification sentence. */
  clientFirstName: string;
  /** Booked services, already joined, e.g. "Knotless Braids". */
  serviceLabel: string;
  /** Short date label, e.g. "Fr., 18.12.". */
  dateLabel: string;
  /** Time range, e.g. "12:00–17:00". */
  timeRange: string;
  /** Name the client explicitly asked for, or null. */
  requestedStaffName: string | null;
  /** Eligible members (offer the booked services and are bookable). */
  people: ReassignPerson[];
  /** Members who do not offer the booked services; listed in the footer note. */
  excludedNames: string[];
  /** The member currently assigned (rendered as „aktuell"). */
  currentStaffId: string | null;
  applying: boolean;
  /** Already-localized 409 message; while set the sheet stays open. */
  errorMessage: string | null;
  onApply: (staffId: string) => void;
  onClose: () => void;
}

const joinNames = (names: string[], lang: string): string => {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  const conjunction = lang === 'en' ? 'and' : 'und';
  return `${names.slice(0, -1).join(', ')} ${conjunction} ${names[names.length - 1]}`;
};

export function ReassignSheet({
  visible,
  clientName,
  clientFirstName,
  serviceLabel,
  dateLabel,
  timeRange,
  requestedStaffName,
  people,
  excludedNames,
  currentStaffId,
  applying,
  errorMessage,
  onApply,
  onClose,
}: Props) {
  const { t, lang } = useLanguage();
  const [selectedId, setSelectedId] = useState<string | null>(currentStaffId);

  // Re-seed the selection every time the sheet opens.
  useEffect(() => {
    if (visible) setSelectedId(currentStaffId);
  }, [visible, currentStaffId]);

  const selected = people.find((person) => person.id === selectedId) ?? null;
  const changed = selectedId != null && selectedId !== currentStaffId;
  const previousName = people.find((person) => person.id === currentStaffId)?.displayName ?? '';

  let info: string;
  if (changed) {
    info = t('ownerBookNotifyClient')
      .replace('{name}', clientFirstName)
      .replace('{staff}', selected?.displayName ?? '');
    if (previousName) {
      info += ' ' + t('ownerBookNotifyPrevious').replace('{name}', previousName);
    }
    if (selected?.isOwner) {
      info += ' ' + t('ownerBookNotifySelfNone');
    }
  } else {
    info = t('ownerBookFooterChoose');
    if (excludedNames.length > 0) {
      info += ' ' + t('ownerBookFooterExcluded').replace('{names}', joinNames(excludedNames, lang));
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('ownerBookClose')}
        />
        <View style={styles.sheet}>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetScroll}>
            <View style={styles.headerRow}>
              <Text style={styles.title}>{t('ownerBookSheetTitle')}</Text>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeButton}
                accessibilityRole="button"
                accessibilityLabel={t('ownerBookClose')}
              >
                <Feather name="x" size={fontSizes.xl} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.headerCard}>
              <Text style={styles.headerCardText}>
                <Text style={styles.headerCardStrong}>{clientName}</Text>
                {` · ${serviceLabel} · ${dateLabel}, ${timeRange}`}
              </Text>
              {requestedStaffName ? (
                <Text style={styles.headerCardText}>
                  {t('ownerBookSheetClientWish').replace('{name}', requestedStaffName)}
                </Text>
              ) : null}
            </View>

            <Text style={styles.hint}>{t('ownerBookSheetHint')}</Text>

            <View accessibilityRole="radiogroup">
              {people.map((person) => {
                const active = person.id === selectedId;
                return (
                  <TouchableOpacity
                    key={person.id}
                    style={[styles.radioRow, active && styles.radioRowActive]}
                    onPress={() => setSelectedId(person.id)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={person.displayName}
                  >
                    <View style={[styles.radioRing, active && styles.radioRingActive]}>
                      {active ? <View style={styles.radioDot} /> : null}
                    </View>
                    <Text style={[styles.radioName, active && styles.radioNameActive]}>
                      {person.displayName}
                    </Text>
                    <Text style={styles.radioNote}>
                      {person.id === currentStaffId
                        ? t('ownerBookCurrentNote')
                        : t('ownerBookFreeNote')}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}

            <View style={styles.infoBox}>
              <Feather
                name="info"
                size={fontSizes.xl}
                color={colors.textSecondary}
                style={styles.infoIcon}
              />
              <Text style={styles.infoText}>{info}</Text>
            </View>

            <TouchableOpacity
              style={[styles.applyButton, (!selectedId || applying) && styles.applyButtonDisabled]}
              disabled={!selectedId || applying}
              onPress={() => {
                if (selectedId) onApply(selectedId);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('ownerBookApply')}
            >
              {applying ? (
                <ActivityIndicator color={colors.background} />
              ) : (
                <Text style={styles.applyButtonText}>{t('ownerBookApply')}</Text>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: borderRadius.lg,
    borderTopRightRadius: borderRadius.lg,
    padding: spacing.lg,
    paddingBottom: spacing.xl,
    maxHeight: '90%',
  },
  sheetScroll: { gap: spacing.md },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCard: {
    backgroundColor: colors.primaryLight,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    gap: spacing.xxxs,
  },
  headerCardText: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: spacing.l,
    color: colors.textPrimary,
  },
  headerCardStrong: { fontFamily: fonts.bodyBold },
  hint: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  radioRow: {
    minHeight: layout.buttonHeight,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.textMuted3,
    backgroundColor: colors.background,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  radioRowActive: {
    borderWidth: spacing.unit + spacing.unit,
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight,
  },
  radioRing: {
    width: spacing.lg,
    height: spacing.lg,
    borderRadius: borderRadius.full,
    borderWidth: spacing.unit + spacing.unit,
    borderColor: colors.textMuted3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioRingActive: { borderColor: colors.coral },
  radioDot: {
    width: spacing.sm,
    height: spacing.sm,
    borderRadius: borderRadius.full,
    backgroundColor: colors.coral,
  },
  radioName: { flex: 1, fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textPrimary },
  radioNameActive: { fontFamily: fonts.bodyBold },
  radioNote: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  errorText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.error },
  infoBox: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
  },
  infoIcon: { marginTop: spacing.xxxs },
  infoText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    lineHeight: spacing.l,
    color: colors.textSecondary,
  },
  applyButton: {
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    backgroundColor: colors.coral,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadows.button,
  },
  applyButtonDisabled: { backgroundColor: colors.borderStrong },
  applyButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.background },
});
