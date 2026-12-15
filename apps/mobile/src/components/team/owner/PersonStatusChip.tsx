// apps/mobile/src/components/team/owner/PersonStatusChip.tsx
// The "Buchbar" / "Nicht buchbar" / "Abwesend {range}" chip on a team list row.
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, fonts, fontSizes, spacing, borderRadius } from '../../../theme';
import { useLanguage } from '@/contexts/LanguageContext';
import type { StaffStatusKind } from '../../../utils/teamOwner';

interface Props {
  kind: StaffStatusKind;
  /** Formatted absence range, shown after "Abwesend" when present. */
  absenceLabel?: string;
}

export function PersonStatusChip({ kind, absenceLabel }: Props) {
  const { t } = useLanguage();

  if (kind === 'absent') {
    return (
      <View style={[styles.chip, { backgroundColor: colors.orangeLight }]}>
        <Text style={[styles.text, { color: colors.warningIcon }]} numberOfLines={1}>
          {t('teamChipAbsentPrefix')}
          {absenceLabel ? ` ${absenceLabel}` : ''}
        </Text>
      </View>
    );
  }

  const bookable = kind === 'bookable';
  return (
    <View style={[styles.chip, { backgroundColor: bookable ? colors.greenLight : colors.surface }]}>
      <Text style={[styles.text, { color: bookable ? colors.green : colors.textSecondary }]}>
        {bookable ? t('teamChipBookable') : t('teamChipNotBookable')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.unit + spacing.unit,
    borderRadius: borderRadius.sm,
  },
  text: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },
});
