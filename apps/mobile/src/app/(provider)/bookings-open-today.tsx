// apps/mobile/src/app/(provider)/bookings-open-today.tsx
// Screen 13 — „Noch offen von heute" (1.0.7 Salon, owner bookings).
// In-app list of today's CONFIRMED/IN_PROGRESS bookings that already ended, so the
// owner can close them (clients can only review after „Abschließen"). There is no
// backend no-show endpoint, so the design's „Nicht erschienen" button is omitted.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../theme';
import { GermanErrorBanner } from '../../components/GermanErrorBanner';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch, apiJson } from '@/services/apiClient';
import { debugError } from '@/utils/logger';
import { formatBookingTime } from '@/utils/format';
import { useSetupStatus } from '@/hooks/useSetupStatus';
import { bulkCompleteBookings } from '@/services/teamService';
import {
  BOOKINGS_PAGE_LIMIT,
  berlinNow,
  chunkBookingIds,
  hasMoreBookings,
  mapBulkCompleteResults,
  openTodayBookings,
  readBookingsPage,
  rowsNeedingStart,
} from '@/utils/teamOwnerBookings';
import type { BulkRowState } from '@/utils/teamOwnerBookings';
import { useHardwareBack } from '@/hooks/useHardwareBack';

interface OpenTodayBooking {
  id: string;
  status?: string | null;
  scheduledDate?: string | null;
  scheduledTime?: string | null;
  totalMinutes?: number | null;
  client?: { firstName?: string | null; lastName?: string | null } | null;
  services?: ReadonlyArray<{ id?: string | null; name?: string | null; durationMin?: number | null }> | null;
  staff?: { id: string; displayName?: string | null } | null;
}

export default function BookingsOpenTodayScreen() {
  const router = useRouter();
  const { lang, t } = useLanguage();
  const setup = useSetupStatus();
  const locale = lang === 'en' ? 'en-US' : 'de-DE';

  // Android hardware back must land where the in-app close button goes (HAI-56).
  const goBackToHome = () => {
    router.replace('/(provider)');
  };
  useHardwareBack(goBackToHome);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [bookings, setBookings] = useState<OpenTodayBooking[]>([]);
  const [rowStates, setRowStates] = useState<Record<string, BulkRowState>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isBulkCompleting, setIsBulkCompleting] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [now, setNow] = useState<Date>(new Date());
  const { today: todayStr, now: nowStr } = berlinNow(now);
  const dayRef = useRef<string>(todayStr);

  // Load every page of today's bookings — `GET /bookings?today=true` is
  // paginated (default 20, newest first), so a single call misses the rest.
  const loadBookings = useCallback(async () => {
    const load = async (): Promise<void> => {
      const requestDay = berlinNow(new Date()).today;
      const all: OpenTodayBooking[] = [];
      let page = 1;
      while (true) {
        const res: any = await apiJson(`/bookings?today=true&page=${page}&limit=${BOOKINGS_PAGE_LIMIT}`, {
          auth: true,
        });
        const { rows, total } = readBookingsPage<OpenTodayBooking>(res);
        all.push(...rows);
        if (rows.length === 0 || total == null) break;
        if (!hasMoreBookings({ page, limit: BOOKINGS_PAGE_LIMIT, total })) break;
        page += 1;
      }
      // A slow load can cross midnight in Berlin; those rows belong to another
      // day. Drop them and load again for the day that is current now.
      if (berlinNow(new Date()).today !== requestDay) {
        return load();
      }
      setBookings(all);
      dayRef.current = requestDay;
    };

    try {
      setLoading(true);
      setLoadError(false);
      await load();
    } catch (error) {
      debugError('Provider open-today bookings load failed', error);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      const current = new Date();
      setNow(current);
      dayRef.current = berlinNow(current).today;
      loadBookings();
    }, [loadBookings]),
  );

  // Keep the wall clock fresh so rows close as their end time passes.
  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  // A new Berlin day means a new set of "today" bookings.
  useEffect(() => {
    if (dayRef.current !== todayStr) {
      dayRef.current = todayStr;
      loadBookings();
    }
  }, [todayStr, loadBookings]);

  const openList = openTodayBookings(bookings, { today: todayStr, now: nowStr });
  const remaining = openList.filter((booking) => rowStates[booking.id] !== 'completed');
  const openCount = remaining.length;
  const needsStartIds = new Set(rowsNeedingStart(openList).map((booking) => booking.id));

  // The backend only completes IN_PROGRESS bookings, so a row the owner never
  // started must be started first — the same `PATCH /bookings/:id/start` the
  // provider Home uses. Returns false on any failure so the caller marks the row.
  const startBookingRow = async (bookingId: string): Promise<boolean> => {
    try {
      const response = await apiFetch(`/bookings/${bookingId}/start`, {
        auth: true,
        method: 'PATCH',
      });
      return response.ok;
    } catch (error) {
      debugError('Provider open-today start failed', error);
      return false;
    }
  };

  const completeOne = async (bookingId: string) => {
    try {
      setBusyId(bookingId);
      if (needsStartIds.has(bookingId)) {
        const started = await startBookingRow(bookingId);
        if (!started) {
          setRowStates((prev) => ({ ...prev, [bookingId]: 'error' }));
          return;
        }
      }
      const result = await bulkCompleteBookings([bookingId]);
      setRowStates((prev) => ({ ...prev, ...mapBulkCompleteResults(result) }));
    } catch (error) {
      debugError('Provider open-today single complete failed', error);
      Alert.alert(t('error'), t('errorUnknown'));
    } finally {
      setBusyId(null);
    }
  };

  const completeAll = async () => {
    try {
      setIsBulkCompleting(true);
      const toComplete: string[] = [];
      for (const booking of remaining) {
        if (needsStartIds.has(booking.id)) {
          const started = await startBookingRow(booking.id);
          if (!started) {
            setRowStates((prev) => ({ ...prev, [booking.id]: 'error' }));
            continue;
          }
        }
        toComplete.push(booking.id);
      }
      if (toComplete.length > 0) {
        // The endpoint accepts at most 50 ids per call (DTO @ArrayMaxSize(50)).
        // Merge every chunk into the row state as it arrives so a later chunk
        // throwing does not hide the rows an earlier chunk already completed.
        for (const chunk of chunkBookingIds(toComplete)) {
          const result = await bulkCompleteBookings(chunk);
          setRowStates((prev) => ({ ...prev, ...mapBulkCompleteResults(result) }));
        }
      }
      setShowConfirm(false);
    } catch (error) {
      debugError('Provider open-today bulk complete failed', error);
      Alert.alert(t('error'), t('errorUnknown'));
    } finally {
      setIsBulkCompleting(false);
    }
  };

  const dateLabel = new Intl.DateTimeFormat(locale, {
    timeZone: 'Europe/Berlin',
    weekday: 'short',
    day: '2-digit',
    month: 'long',
  }).format(now);

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('ownerBookOpenTitle')}</Text>
        <TouchableOpacity
          style={styles.closeButton}
          onPress={goBackToHome}
          accessibilityRole="button"
          accessibilityLabel={t('ownerBookClose')}
        >
          <Feather name="x" size={fontSizes.xxl} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color={colors.coral} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false}>
          <GermanErrorBanner
            visible={loadError}
            message={t('errorUnknown')}
            actionLabel={t('appointmentsRetry')}
            onAction={loadBookings}
          />
          <Text style={styles.subtitle}>
            {dateLabel} · {t('ownerBookOpenSubtitle')}
          </Text>

          {openList.length === 0 ? (
            loadError ? null : (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>{t('dashboardNoAppts')}</Text>
              </View>
            )
          ) : (
            openList.map((booking) => {
              const rowState = rowStates[booking.id];
              const closed = rowState === 'completed';
              const failed = rowState != null && rowState !== 'completed';
              const firstName = booking.client?.firstName ?? '';
              const lastNameInitial = booking.client?.lastName?.charAt(0);
              const clientName = `${firstName}${lastNameInitial ? ` ${lastNameInitial}.` : ''}`.trim();
              const serviceNames = (booking.services ?? [])
                .map((service) => service.name)
                .filter((name): name is string => Boolean(name))
                .join(', ');
              const staffName = setup.teamMode ? booking.staff?.displayName : null;

              return (
                <View key={booking.id} style={styles.card}>
                  <View style={styles.cardTop}>
                    <Text style={styles.time}>{formatBookingTime(booking.scheduledTime, lang) || '—'}</Text>
                    <View style={styles.cardInfo}>
                      <Text style={styles.client} numberOfLines={1}>{clientName}</Text>
                      <Text style={styles.service} numberOfLines={1}>
                        {serviceNames}
                        {staffName ? ` · ${t('ownerBookPersonWith').replace('{name}', staffName)}` : ''}
                      </Text>
                    </View>
                  </View>

                  {closed ? (
                    <View style={styles.doneRow}>
                      <Feather name="check-circle" size={fontSizes.lg} color={colors.green} />
                      <Text style={styles.doneText}>{t('ownerBookDone')}</Text>
                    </View>
                  ) : failed ? (
                    <View style={styles.errorRow}>
                      <Feather name="alert-circle" size={fontSizes.lg} color={colors.error} />
                      <Text style={styles.errorRowText}>{t('errorUnknown')}</Text>
                    </View>
                  ) : (
                    <TouchableOpacity
                      style={styles.completeButton}
                      onPress={() => completeOne(booking.id)}
                      disabled={busyId === booking.id}
                      accessibilityRole="button"
                    >
                      {busyId === booking.id ? (
                        <ActivityIndicator color={colors.background} />
                      ) : (
                        <Text style={styles.completeButtonText}>{t('ownerBookComplete')}</Text>
                      )}
                    </TouchableOpacity>
                  )}
                </View>
              );
            })
          )}

          {showConfirm && openCount > 0 && (
            <View style={styles.confirmCard} accessibilityRole="alert">
              <Text style={styles.confirmTitle}>
                {t('ownerBookConfirmTitle').replace('{n}', String(openCount))}
              </Text>
              <Text style={styles.confirmBody}>{t('ownerBookConfirmBody')}</Text>
              <View style={styles.confirmActions}>
                <TouchableOpacity
                  style={styles.confirmCancel}
                  onPress={() => setShowConfirm(false)}
                  disabled={isBulkCompleting}
                >
                  <Text style={styles.confirmCancelText}>{t('cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.confirmYes}
                  onPress={completeAll}
                  disabled={isBulkCompleting}
                >
                  {isBulkCompleting ? (
                    <ActivityIndicator color={colors.background} />
                  ) : (
                    <Text style={styles.confirmYesText}>{t('ownerBookConfirmYes')}</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}

          {!showConfirm && openCount > 1 && (
            <TouchableOpacity
              style={styles.allButton}
              onPress={() => setShowConfirm(true)}
              accessibilityRole="button"
            >
              <Text style={styles.allButtonText}>
                {t('ownerBookCompleteAll').replace('{n}', String(openCount))}
              </Text>
            </TouchableOpacity>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
    backgroundColor: colors.background,
  },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary },
  closeButton: { width: layout.iconButton + spacing.xxs, height: layout.iconButton + spacing.xxs, justifyContent: 'center', alignItems: 'center' },

  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xxxxxl },
  subtitle: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: fontSizes.sm + spacing.xs, marginBottom: spacing.lg },

  card: {
    flexDirection: 'column',
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surfaceCard,
    borderRadius: borderRadius.md,
    marginBottom: spacing.md,
    ...shadows.card,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  time: { width: spacing.xxl + spacing.xxs + spacing.xxs, fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  cardInfo: { flex: 1, gap: spacing.xxxs },
  client: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  service: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  completeButton: {
    height: layout.inputHeight,
    borderRadius: borderRadius.md,
    backgroundColor: colors.coral,
    justifyContent: 'center',
    alignItems: 'center',
  },
  completeButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.background },

  doneRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  doneText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.green },

  errorRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  errorRowText: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.error },

  confirmCard: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    marginBottom: spacing.md,
  },
  confirmTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary, lineHeight: fontSizes.md + spacing.xs },
  confirmBody: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: fontSizes.sm + spacing.xs },
  confirmActions: { flexDirection: 'row', gap: spacing.xs },
  confirmCancel: {
    flex: 1,
    height: layout.inputHeight,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmCancelText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  confirmYes: {
    flex: 1,
    height: layout.inputHeight,
    borderRadius: borderRadius.md,
    backgroundColor: colors.coral,
    justifyContent: 'center',
    alignItems: 'center',
  },
  confirmYesText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.background },

  allButton: {
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  allButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },

  emptyCard: {
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    borderStyle: 'dashed',
    borderRadius: borderRadius.md,
    padding: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textTertiary },
});
