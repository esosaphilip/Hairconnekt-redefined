// apps/mobile/src/components/team/owner/InitialsAvatar.tsx
// Initials avatar for a team member (no photo upload exists yet — see HAI-30 report).
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, fonts, fontSizes } from '../../../theme';
import { initialsOf } from '../../../utils/teamOwner';

// Deterministic tint per name, matching the design's four avatar tints.
const PALETTE = [
  { bg: colors.primaryLight, fg: colors.primary },
  { bg: colors.tealLight, fg: colors.teal },
  { bg: colors.orangeLight, fg: colors.warningIcon },
  { bg: colors.infoLight, fg: colors.blue },
];

const paletteFor = (name: string): { bg: string; fg: string } => {
  let sum = 0;
  for (let i = 0; i < name.length; i += 1) sum += name.charCodeAt(i);
  return PALETTE[sum % PALETTE.length];
};

interface Props {
  name: string;
  size?: number;
}

export function InitialsAvatar({ name, size = 40 }: Props) {
  const { bg, fg } = paletteFor(name || '?');
  const fontSize = size >= 64 ? fontSizes.xxl : fontSizes.md;

  return (
    <View
      style={[styles.base, { width: size, height: size, borderRadius: size / 2, backgroundColor: bg }]}
    >
      <Text style={[styles.text, { color: fg, fontSize }]} numberOfLines={1}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center' },
  text: { fontFamily: fonts.heading },
});
