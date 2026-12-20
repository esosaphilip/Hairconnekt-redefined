import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, StyleSheet, SafeAreaView, TouchableOpacity, ScrollView, ActivityIndicator, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, shadows, borderRadius, layout } from '../../theme';
import { tokenStorage } from '../../utils/token-storage';
import { API } from '../../utils/api';
import { bookingStatusLabel } from '../../utils/booking-status';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatAmount, formatBookingTime } from '@/utils/format';
import { debugError } from '@/utils/logger';
import { apiJson, getApiMessage } from '@/services/apiClient';
import { mapHttpError } from '@/utils/error-messages';
import { getBookingLocation } from '@/utils/bookingLocation';
import { useSetupStatus } from '@/hooks/useSetupStatus';
import { listStaff } from '@/services/teamService';
import type { Staff } from '@/types/team';
import { bookingPersonLine, filterBookingsByStaff } from '@/utils/teamOwnerBookings';

interface BookingItem {
  id: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:mm
  status: string;
  totalPrice: number;
  client: { firstName: string; lastName: string };
  services: { name: string; durationMin: number; price: number }[];
  staff?: { id: string; displayName?: string | null } | null;
}

interface BlockItem {
  id: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  startTime: string | null; // HH:mm or null
  endTime: string | null;   // HH:mm or null
  isAllDay: boolean;
  reason: string;
}

export default function ProviderCalendarScreen() {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const locale = lang === 'en' ? 'en-US' : 'de-DE';
  const days = lang === 'en'
    ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    : ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const addBlockLabel = t('calendarAddBlockedTime');
  const previousMonthLabel = t('calendarPreviousMonth');
  const nextMonthLabel = t('calendarNextMonth');
  const removeBlockLabel = t('calendarDeleteBlockedTime');

  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [bookings, setBookings] = useState<BookingItem[]>([]);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const setup = useSetupStatus();
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [staffFilter, setStaffFilter] = useState<string | null>(null);

  useEffect(() => {
    loadData();
  }, [currentMonth]);

  // Team mode only: the chips of the calendar person filter.
  useEffect(() => {
    if (!setup.teamMode) {
      setStaffList([]);
      setStaffFilter(null);
      return;
    }
    let active = true;
    (async () => {
      try {
        const staff = await listStaff();
        if (active) setStaffList(Array.isArray(staff) ? staff : []);
      } catch (error) {
        debugError('Provider calendar staff load failed', error);
      }
    })();
    return () => {
      active = false;
    };
  }, [setup.teamMode]);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const token = await tokenStorage.getAccessToken();
      const monthStr = `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`;
      
      const [bookingsRes, blocksRes] = await Promise.all([
        fetch(`${API}/bookings?month=${monthStr}`, { headers: { 'Authorization': `Bearer ${token}` } }).catch(() => null),
        fetch(`${API}/providers/me/blocks`, { headers: { 'Authorization': `Bearer ${token}` } }).catch(() => null),
      ]);

      if (bookingsRes?.ok) {
        const bookingsData = await bookingsRes.json();
        setBookings(bookingsData.data || []);
      } else {
        setBookings([]);
      }

      if (blocksRes?.ok) {
        const blocksData = await blocksRes.json();
        setBlocks(Array.isArray(blocksData) ? blocksData : (blocksData.data || []));
      } else {
        setBlocks([]);
      }
    } catch (error) {
      debugError('Provider calendar load failed', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteBlock = (blockId: string, blockReason: string) => {
    const reason = blockReason || t('calendarDeleteBlockFallbackReason');
    Alert.alert(
      t('calendarDeleteBlockTitle'),
      t('calendarDeleteBlockBody').replace('{reason}', reason),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              await apiJson<void>(`/providers/me/blocks/${blockId}`, {
                method: 'DELETE',
                auth: true,
              });
              setBlocks((prev) => prev.filter((b) => b.id !== blockId));
            } catch (err: any) {
              const specific = getApiMessage(err?.body ?? err?.response?.data) ?? undefined;
              const message = mapHttpError(err?.status ?? err?.response?.status ?? 0, specific, lang);
              Alert.alert(t('error'), message ?? t('calendarDeleteBlockError'));
            }
          },
        },
      ],
    );
  };

  const handlePrevMonth = () => {
    setCurrentMonth(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentMonth(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  };

  const handleJumpToToday = () => {
    const today = new Date();
    setCurrentMonth(new Date(today.getFullYear(), today.getMonth(), 1));
    setSelectedDate(today);
  };

  const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
  const getFirstDayOfMonth = (year: number, month: number) => {
    const day = new Date(year, month, 1).getDay();
    return day === 0 ? 6 : day - 1; // Adjust so Monday is 0
  };

  /** Format YYYY-MM-DD from a Date or return the date string */
  const toDateStr = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  /** Check if a date string falls within a block's date range */
  const dateInBlockRange = (dateStr: string, block: BlockItem) => {
    return dateStr >= block.startDate && dateStr <= block.endDate;
  };

  const renderCalendarGrid = () => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const daysInMonth = getDaysInMonth(year, month);
    const firstDay = getFirstDayOfMonth(year, month);
    
    const today = new Date();
    const todayStr = toDateStr(today);
    const selectedStr = toDateStr(selectedDate);

    const grid = [];
    let dayCount = 1;
    let cellKey = 0;

    for (let row = 0; row < 6; row++) {
      const week = [];
      for (let col = 0; col < 7; col++) {
        if (row === 0 && col < firstDay) {
          week.push(<View key={`cell-${cellKey++}`} style={styles.dayCell} />);
        } else if (dayCount > daysInMonth) {
          week.push(<View key={`cell-${cellKey++}`} style={styles.dayCell} />);
        } else {
          const date = new Date(year, month, dayCount);
          const dateStr = toDateStr(date);
          const isToday = dateStr === todayStr;
          const isSelected = dateStr === selectedStr;
          const isPast = date < new Date(today.getFullYear(), today.getMonth(), today.getDate());

          // Check for dots — match by scheduledDate (YYYY-MM-DD string)
          const hasBooking = bookings.some(b => b.scheduledDate === dateStr);
          const hasBlock = blocks.some(b => dateInBlockRange(dateStr, b));

          week.push(
            <TouchableOpacity 
              key={`cell-${cellKey++}`} 
              style={styles.dayCell}
              onPress={() => setSelectedDate(date)}
              accessibilityRole="button"
              accessibilityLabel={date.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })}
            >
              <View style={[
                styles.dayCircle,
                isToday && styles.todayCircle,
                isSelected && !isToday && styles.selectedCircle
              ]}>
                <Text style={[
                  styles.dayText,
                  isPast && styles.pastDayText,
                  (isToday || isSelected) && styles.activeDayText
                ]}>
                  {dayCount}
                </Text>
              </View>
              <View style={styles.dotsRow}>
                {hasBooking && <View style={[styles.dot, { backgroundColor: colors.green }]} />}
                {hasBlock && <View style={[styles.dot, { backgroundColor: colors.orange }]} />}
              </View>
            </TouchableOpacity>
          );
          dayCount++;
        }
      }
      grid.push(<View key={`row-${row}`} style={styles.weekRow}>{week}</View>);
      if (dayCount > daysInMonth) break;
    }
    return grid;
  };

  const getSelectedDayItems = () => {
    const dateStr = toDateStr(selectedDate);

    const dayBookings = bookings.filter(b => b.scheduledDate === dateStr);
    const dayBlocks = blocks.filter(b => dateInBlockRange(dateStr, b));

    return { dayBookings, dayBlocks };
  };

  const { dayBookings, dayBlocks } = getSelectedDayItems();

  // Team mode only: „Alle" (null) keeps every booking, a chip narrows to one person.
  const visibleDayBookings = setup.teamMode
    ? filterBookingsByStaff(dayBookings, staffFilter)
    : dayBookings;
  
  const potentialEarnings = dayBookings
    .filter(b => b.status === 'CONFIRMED' || b.status === 'COMPLETED' || b.status === 'IN_PROGRESS')
    .reduce((sum, b) => sum + (Number(b.totalPrice) || 0), 0);

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('calendarTitle')}</Text>
        <TouchableOpacity style={styles.addButton} onPress={() => router.push('/(provider)/block-time')} accessibilityRole="button" accessibilityLabel={addBlockLabel}>
          <Feather name="plus" size={24} color={colors.coral} />
        </TouchableOpacity>
      </View>

      <View style={styles.monthHeader}>
        <TouchableOpacity onPress={handlePrevMonth} style={styles.chevronBtn} accessibilityRole="button" accessibilityLabel={previousMonthLabel}>
          <Feather name="chevron-left" size={24} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.monthText}>
          {currentMonth.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}
        </Text>
        <View style={styles.monthRightRow}>
          <TouchableOpacity onPress={handleJumpToToday} style={styles.todayPill}>
            <Text style={styles.todayPillText}>{t('calendarToday')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={handleNextMonth} style={styles.chevronBtn} accessibilityRole="button" accessibilityLabel={nextMonthLabel}>
            <Feather name="chevron-right" size={24} color={colors.primary} />
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.daysHeaderRow}>
        {days.map((d, i) => <Text key={i} style={styles.dayHeaderText}>{d}</Text>)}
      </View>

      <View style={styles.calendarGrid}>
        {isLoading ? (
          <View style={styles.calendarLoader}><ActivityIndicator color={colors.coral} /></View>
        ) : (
          renderCalendarGrid()
        )}
      </View>

      <ScrollView style={styles.agendaContainer} contentContainerStyle={styles.agendaContent}>
        <Text style={styles.agendaDateHeading}>
          {selectedDate.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })}
        </Text>

        <Text style={styles.earningsText}>{t('dashboardEarnings')}: €{formatAmount(potentialEarnings, lang)}</Text>

        {setup.teamMode && staffList.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterScroll}
            contentContainerStyle={styles.filterRow}
          >
            <TouchableOpacity
              style={[styles.filterChip, staffFilter === null && styles.filterChipActive]}
              onPress={() => setStaffFilter(null)}
              accessibilityRole="radio"
              accessibilityState={{ selected: staffFilter === null }}
            >
              <Text style={[styles.filterChipText, staffFilter === null && styles.filterChipTextActive]}>
                {t('ownerBookFilterAll')}
              </Text>
            </TouchableOpacity>
            {staffList.map((member) => {
              const active = staffFilter === member.id;
              return (
                <TouchableOpacity
                  key={member.id}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => setStaffFilter(member.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={member.displayName}
                >
                  <View style={[styles.filterDot, active && styles.filterDotActive]}>
                    <Text style={[styles.filterDotText, active && styles.filterDotTextActive]}>
                      {(member.displayName || '?').charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <Text style={[styles.filterChipText, active && styles.filterChipTextActive]} numberOfLines={1}>
                    {member.displayName}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        {visibleDayBookings.length === 0 && dayBlocks.length === 0 ? (
          <Text style={styles.emptyText}>{t('calendarNoAppts')}</Text>
        ) : (
          <>
            {dayBlocks.map(block => (
              <View key={block.id} style={styles.blockCard}>
                <View style={styles.blockCardHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.blockTitle}>🚫 {t('calendarBlocked')}: {block.reason || t('blockTimeNoReason')}</Text>
                    <Text style={styles.blockTime}>
                      {block.isAllDay ? t('calendarAllDay') : `${block.startTime || ''} – ${block.endTime || ''}`}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={() => handleDeleteBlock(block.id, block.reason || '')}
                    style={styles.blockDeleteButton}
                    hitSlop={{ top: spacing.xs, bottom: spacing.xs, left: spacing.xs, right: spacing.xs }}
                    accessibilityRole="button"
                    accessibilityLabel={removeBlockLabel}
                  >
                    <Feather name="trash-2" size={fontSizes.md} color={colors.warningIcon} />
                  </TouchableOpacity>
                </View>
              </View>
            ))}

            {visibleDayBookings.map(booking => {
              const bookLoc = getBookingLocation(booking, 'provider', {
                tNote: t('bookingLocationAfterAccepting'),
                tNotProvided: t('bookingLocationNoAddress'),
                tAtYourStudio: t('bookingLocationAtProviderStudio'),
              });
              return (
              <TouchableOpacity 
                key={booking.id} 
                style={styles.bookingCard}
                onPress={() =>
                  router.push({
                    pathname:
                      booking.status === 'PENDING'
                        ? ('/(provider)/booking-request/[id]' as any)
                        : ('/(provider)/appointments/[id]' as any),
                    params: { id: booking.id },
                  })
                }
              >
                <View style={styles.bookingCardInner}>
                  <View style={styles.bookingHeaderRow}>
                    <Text style={styles.bookingTime}>{formatBookingTime(booking.scheduledTime, lang) || '—'}</Text>
                    <View style={[
                      styles.statusBadge, 
                      booking.status === 'CONFIRMED' ? styles.statusConfirmed : styles.statusPending
                    ]}>
                      <Text style={[
                        styles.statusText, 
                        booking.status === 'CONFIRMED' ? styles.statusConfirmedText : styles.statusPendingText
                      ]}>
                        {bookingStatusLabel(booking.status, lang)}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.bookingClient}>{booking.client?.firstName} {booking.client?.lastName}</Text>
                  {(() => {
                    const line = bookingPersonLine({
                      teamMode: setup.teamMode,
                      staff: booking.staff ?? null,
                    });
                    if (line.kind === 'name') {
                      return (
                        <Text style={styles.bookingPerson}>
                          {t('ownerBookPersonWith').replace('{name}', line.name)}
                        </Text>
                      );
                    }
                    if (line.kind === 'open') {
                      return <Text style={styles.bookingPerson}>{t('ownerBookPersonOpen')}</Text>;
                    }
                    return null;
                  })()}
                  <View style={styles.bookingServiceRow}>
                    <View style={styles.serviceChip}>
                      <Text style={styles.serviceChipText}>{booking.services?.[0]?.name || 'Service'}</Text>
                    </View>
                    <Text style={styles.bookingPrice}>€{formatAmount(booking.totalPrice, lang)}</Text>
                  </View>
                  {bookLoc.displayLines[0] && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: spacing.sm }}>
                      <Feather name="map-pin" size={fontSizes.sm} color={colors.textSecondary} style={{ marginRight: spacing.xxs }} />
                      <Text style={styles.bookingClient} numberOfLines={1}>{bookLoc.displayLines[0]}</Text>
                    </View>
                  )}
                </View>
              </TouchableOpacity>
              );
            })}
          </>
        )}
      </ScrollView>

      {/* FAB Button */}
      <TouchableOpacity
        style={styles.fab}
        onPress={() => router.push('/(provider)/block-time')}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={addBlockLabel}
      >
        <Feather name="plus" size={fontSizes.xxxl} color={colors.background} />
      </TouchableOpacity>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  addButton: { padding: spacing.xs },

  monthHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.sm,
  },
  monthText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xl, color: colors.primary },
  chevronBtn: { padding: spacing.xs },
  monthRightRow: { flexDirection: 'row', alignItems: 'center' },
  todayPill: {
    backgroundColor: colors.tealLight,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs + spacing.xxxs,
    borderRadius: borderRadius.md,
    marginRight: spacing.sm,
  },
  todayPillText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.xs, color: colors.teal },

  daysHeaderRow: {
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
    marginBottom: spacing.xs,
  },
  dayHeaderText: { flex: 1, textAlign: 'center', fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textTertiary },

  calendarGrid: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, borderBottomWidth: spacing.unit, borderBottomColor: colors.border },
  calendarLoader: { height: layout.heroHeight - spacing.l, justifyContent: 'center', alignItems: 'center' },
  weekRow: { flexDirection: 'row', marginBottom: spacing.xs },
  dayCell: { flex: 1, alignItems: 'center', height: layout.inputHeight - spacing.xxs },
  dayCircle: { width: spacing.xl, height: spacing.xl, borderRadius: borderRadius.md, justifyContent: 'center', alignItems: 'center' },
  todayCircle: { backgroundColor: colors.coral },
  selectedCircle: { backgroundColor: colors.primary },
  dayText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textPrimary },
  pastDayText: { color: colors.textTertiary },
  activeDayText: { color: colors.background, fontFamily: fonts.bodyBold },
  
  dotsRow: { flexDirection: 'row', marginTop: spacing.xxxs, height: spacing.xxs },
  dot: { width: spacing.xxs, height: spacing.xxs, borderRadius: borderRadius.xs, marginHorizontal: spacing.unit },

  agendaContainer: { flex: 1, backgroundColor: colors.surfaceCard },
  agendaContent: { padding: spacing.lg, paddingBottom: spacing.xxxxl },
  agendaDateHeading: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.primary, marginBottom: spacing.xxs },
  earningsText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.teal, marginBottom: spacing.lg },

  filterScroll: { flexGrow: 0, marginBottom: spacing.md },
  filterRow: { flexDirection: 'row', gap: spacing.xs, paddingRight: spacing.lg },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    height: 44,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.pill,
    borderWidth: spacing.unit,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  filterChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  filterChipText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary },
  filterChipTextActive: { color: colors.background, fontFamily: fonts.bodyBold },
  filterDot: {
    width: spacing.l,
    height: spacing.l,
    borderRadius: borderRadius.full,
    backgroundColor: colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterDotActive: { backgroundColor: colors.background },
  filterDotText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xxs, color: colors.primary },
  filterDotTextActive: { color: colors.primary },

  emptyText: { textAlign: 'center', fontFamily: fonts.body, color: colors.textSecondary, marginTop: spacing.xl },

  blockCard: {
    backgroundColor: colors.orangeLight,
    borderWidth: spacing.unit,
    borderColor: colors.orange,
    borderStyle: 'dashed',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  blockCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  blockDeleteButton: {
    padding: spacing.xxs,
    marginLeft: spacing.sm,
  },
  blockTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.orange, marginBottom: spacing.xxs },
  blockTime: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.orange },

  bookingCard: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.md,
    marginBottom: spacing.md,
    ...shadows.card,
    borderLeftWidth: spacing.xxs,
    borderLeftColor: colors.green,
  },
  bookingCardInner: { padding: spacing.md },
  bookingHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xxs },
  bookingTime: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.textPrimary },
  bookingClient: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.sm },
  bookingPerson: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.primary, marginTop: -spacing.xs, marginBottom: spacing.sm },
  bookingServiceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  serviceChip: { backgroundColor: colors.surface, paddingHorizontal: spacing.s, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  serviceChipText: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textSecondary },
  bookingPrice: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.primary },
  
  statusBadge: { paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  statusConfirmed: { backgroundColor: colors.greenLight },
  statusPending: { backgroundColor: colors.orangeLight },
  statusText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xxs },
  statusConfirmedText: { color: colors.green },
  statusPendingText: { color: colors.orange },

  fab: {
    position: 'absolute',
    bottom: spacing.lg,
    right: spacing.lg,
    width: layout.fabSize,
    height: layout.fabSize,
    borderRadius: layout.fabSize / 2,
    backgroundColor: colors.coral,
    justifyContent: 'center',
    alignItems: 'center',
    ...shadows.button,
    elevation: 6,
  },
});
