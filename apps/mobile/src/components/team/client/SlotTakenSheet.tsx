// apps/mobile/src/components/team/client/SlotTakenSheet.tsx
// 1.0.7 Salon — design screen 21: "Diese Zeit wurde gerade vergeben".
// A bottom sheet shown on a 409 (SLOT_TAKEN / STAFF_NOT_AVAILABLE) carrying `alternatives`.
// Shared by the booking details step and the reschedule screen.
import React from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, layout } from '../../../theme';
import { useLanguage } from '@/contexts/LanguageContext';
import type { SlotAlternativeOption } from '@/utils/teamClient';

interface Props {
  visible: boolean;
  /** Tappable alternative slots (already mapped + localized). */
  alternatives: SlotAlternativeOption[];
  /** Already-localized short label of the taken day, e.g. "Mo., 14.12.". */
  dateLabel: string;
  /** Taken start time, e.g. "12:00". */
  time: string;
  /** Chosen person's name, or null for "Keine Präferenz". */
  staffName?: string | null;
  onSelect: (option: SlotAlternativeOption) => void;
  onChooseOtherTime: () => void;
}

export function SlotTakenSheet({
  visible,
  alternatives,
  dateLabel,
  time,
  staffName,
  onSelect,
  onChooseOtherTime,
}: Props) {
  const { t } = useLanguage();

  const body = (staffName ? t('teamClientSlotTakenTextPerson') : t('teamClientSlotTakenTextAny'))
    .replace('{date}', dateLabel)
    .replace('{time}', time)
    .replace('{name}', staffName ?? '');

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onChooseOtherTime}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onChooseOtherTime}>
        <View style={styles.sheet}>
          <View style={styles.iconCircle}>
            <Feather name="clock" size={fontSizes.xxxl} color={colors.warningIcon} />
          </View>

          <Text style={styles.title}>{t('teamClientSlotTakenTitle')}</Text>
          <Text style={styles.body}>{body}</Text>

          {alternatives.map((option) => (
            <TouchableOpacity
              key={option.id}
              style={styles.optionRow}
              onPress={() => onSelect(option)}
              accessibilityRole="button"
              accessibilityLabel={`${option.dateLabel}, ${option.time}`}
            >
              <Text style={styles.optionTime}>
                {option.dateLabel}, {option.time}
              </Text>
              {staffName ? (
                <Text style={styles.optionStaff}>
                  {t('teamClientAtName').replace('{name}', staffName)}
                </Text>
              ) : null}
            </TouchableOpacity>
          ))}

          <TouchableOpacity
            style={styles.otherButton}
            onPress={onChooseOtherTime}
            accessibilityRole="button"
            accessibilityLabel={t('teamClientChooseOtherTime')}
          >
            <Text style={styles.otherButtonText}>{t('teamClientChooseOtherTime')}</Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.background,
    borderTopLeftRadius: borderRadius.lg,
    borderTopRightRadius: borderRadius.lg,
    padding: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  iconCircle: {
    width: spacing.xxxxl,
    height: spacing.xxxxl,
    borderRadius: borderRadius.full,
    backgroundColor: colors.orangeLight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    fontFamily: fonts.heading,
    fontSize: fontSizes.xxl,
    color: colors.primary,
  },
  body: {
    fontFamily: fonts.body,
    fontSize: fontSizes.md,
    lineHeight: 24,
    color: colors.textSecondary,
  },
  optionRow: {
    minHeight: 52,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    backgroundColor: colors.background,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  optionTime: {
    fontFamily: fonts.bodyBold,
    fontSize: fontSizes.md,
    color: colors.textPrimary,
  },
  optionStaff: {
    fontFamily: fonts.body,
    fontSize: fontSizes.sm,
    color: colors.textSecondary,
  },
  otherButton: {
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: spacing.xxs,
  },
  otherButtonText: {
    fontFamily: fonts.bodyBold,
    fontSize: fontSizes.md,
    color: colors.primary,
  },
});
