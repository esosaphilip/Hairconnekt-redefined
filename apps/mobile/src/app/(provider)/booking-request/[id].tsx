import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, SafeAreaView, TouchableOpacity, ScrollView, ActivityIndicator, Alert, Image } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, shadows, borderRadius, layout } from '../../../theme';
import { bookingStatus, bookingStatusLabel } from '../../../utils/booking-status';
import { ownerRequestStatusCopyKey, ownerRequestStatusTone } from '../../../utils/autoAccept';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatAmount, formatBookingTime } from '@/utils/format';
import { debugError } from '@/utils/logger';
import { ApiError, apiJson } from '@/services/apiClient';
import { mapHttpError } from '@/utils/error-messages';
import { openPhoneCall } from '@/utils/phone-call';
import { getBookingLocation } from '@/utils/bookingLocation';
import { useSetupStatus } from '@/hooks/useSetupStatus';
import { acceptBooking, listStaff } from '@/services/teamService';
import type { Staff } from '@/types/team';
import { parseTeamError } from '@/utils/teamErrors';
import {
  eligibleStaffForBooking,
  isRequestedWish,
  preselectStaffId,
  staffMissingBookedServices,
} from '@/utils/teamOwnerBookings';
import { ReassignSheet } from '@/components/team/owner/ReassignSheet';
import { useHardwareBack } from '@/hooks/useHardwareBack';

type BookingParticipant = {
  id: string;
  firstName: string;
  lastName: string;
  phone?: string;
  avatarUrl?: string;
  totalBookings?: number;
};

type BookingServiceItem = {
  id: string;
  name: string;
  durationMin?: number;
};

type BookingAddress = {
  street?: string;
  houseNumber?: string;
  postalCode?: string | null;
  city?: string;
};

type BookingDetail = {
  id: string;
  status?: string;
  scheduledDate: string;
  scheduledTime: string;
  totalMinutes?: number;
  totalPrice: number;
  isMobile?: boolean;
  clientNotes?: string;
  client: BookingParticipant;
  address?: BookingAddress;
  services?: BookingServiceItem[];
  staff?: { id: string; displayName?: string | null } | null;
  requestedStaffId?: string | null;
};

type BookingDetailResponse = BookingDetail | { data?: BookingDetail };
type ConversationResponse = { id?: string; data?: { id?: string } };

export default function BookingRequestScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams();
  const { lang, t } = useLanguage();
  const bookingId = String(id ?? '');

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToCalendar = () => {
    router.replace('/(provider)/calendar');
  };
  useHardwareBack(goBackToCalendar);

  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAccepting, setIsAccepting] = useState(false);
  const [isDeclining, setIsDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setup = useSetupStatus();
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [showPersonSheet, setShowPersonSheet] = useState(false);
  const [personError, setPersonError] = useState<string | null>(null);

  useEffect(() => {
    if (bookingId) {
      loadBooking();
    }
  }, [bookingId]);

  // Team mode only: the members who can take this request.
  useEffect(() => {
    if (!setup.teamMode) {
      setStaffList([]);
      return;
    }
    let active = true;
    (async () => {
      try {
        const staff = await listStaff();
        if (active) setStaffList(Array.isArray(staff) ? staff : []);
      } catch (err) {
        debugError('Provider booking request staff load failed', err);
      }
    })();
    return () => {
      active = false;
    };
  }, [setup.teamMode]);

  // Preselection: current assignment, else the client's wish, else none.
  useEffect(() => {
    if (!setup.teamMode || !booking) {
      setSelectedStaffId(null);
      return;
    }
    const eligible = eligibleStaffForBooking(booking, staffList);
    setSelectedStaffId(preselectStaffId(booking, eligible.map((member) => member.id)));
  }, [booking, staffList, setup.teamMode]);

  const extractBooking = (payload: BookingDetailResponse): BookingDetail | null =>
    'data' in payload ? payload.data ?? null : (payload as BookingDetail);

  const getErrorMessage = (err: unknown, fallback: string): string => {
    if (err instanceof ApiError) {
      const body = err.body;
      if (body && typeof body === 'object' && 'message' in body) {
        const message = (body as { message?: unknown }).message;
        if (typeof message === 'string' && message.trim()) {
          return message;
        }
      }
      return mapHttpError(err.status, fallback, lang);
    }
    return fallback;
  };

  const loadBooking = async () => {
    try {
      setIsLoading(true);
      setError(null);
      const payload = await apiJson<BookingDetailResponse>(`/bookings/${bookingId}`, {
        auth: true,
      });
      setBooking(extractBooking(payload));
    } catch (err) {
      debugError('Provider booking request load failed', err);
      setError(getErrorMessage(err, t('errorUnknown')));
    } finally {
      setIsLoading(false);
    }
  };

  const handleAccept = async () => {
    try {
      setIsAccepting(true);
      setPersonError(null);
      await acceptBooking(
        bookingId,
        setup.teamMode && selectedStaffId ? { staffId: selectedStaffId } : {},
      );
      router.replace(`/(provider)/appointments/${bookingId}`);
    } catch (err) {
      debugError('Provider booking accept failed', err);
      const parsed = parseTeamError(err);
      if (parsed.code === 'NO_STAFF_AVAILABLE' || parsed.code === 'STAFF_NOT_AVAILABLE') {
        // Keep the screen so the owner can pick another member.
        setPersonError(parsed.message);
      } else {
        Alert.alert(t('error'), getErrorMessage(err, t('errorUnknown')));
        await loadBooking();
      }
    } finally {
      setIsAccepting(false);
    }
  };

  const handleDecline = () => {
    Alert.alert(
      t('bookingRequestDeclineTitle'),
      t('bookingRequestDeclineBody'),
      [
        { text: t('back'), style: 'cancel' },
        { 
          text: t('bookingRequestDecline'), 
          style: 'destructive',
          onPress: async () => {
            try {
              setIsDeclining(true);
              await apiJson<unknown>(`/bookings/${bookingId}/decline`, {
                auth: true,
                method: 'PATCH',
              });
              router.replace('/(provider)/calendar');
            } catch (err) {
              debugError('Provider booking decline failed', err);
              Alert.alert(t('error'), getErrorMessage(err, t('errorUnknown')));
              await loadBooking();
            } finally {
              setIsDeclining(false);
            }
          }
        }
      ]
    );
  };

  const handleMessage = async () => {
    const recipientId = booking?.client?.id as string | undefined;
    if (!recipientId) return;
    try {
      const payload = await apiJson<ConversationResponse>('/chat/conversations', {
        auth: true,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientId }),
      });
      const conversationId = payload.data?.id ?? payload.id;
      if (conversationId) {
        router.push(`/(shared)/chat/${conversationId}` as any);
      }
    } catch (err) {
      debugError('Provider booking request chat open failed', err);
      Alert.alert(t('error'), getErrorMessage(err, t('errorUnknown')));
    }
  };

  const handleCall = () => {
    if (booking?.client?.phone) {
      void openPhoneCall(booking.client.phone, lang);
    } else {
      Alert.alert(t('phoneMissingTitle'), t('phoneMissingBody'));
    }
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </SafeAreaView>
    );
  }

  if (error || !booking) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Text style={styles.errorText}>{error || t('appointmentsNotFound')}</Text>
        <TouchableOpacity style={styles.backButtonCenter} onPress={goBackToCalendar}>
          <Text style={styles.backButtonText}>{t('back')}</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const d = new Date(booking.scheduledDate);
  const dateStr = d.toLocaleDateString(lang === 'en' ? 'en-US' : 'de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeStr = formatBookingTime(booking.scheduledTime, lang);
  const eligibleStaff = setup.teamMode ? eligibleStaffForBooking(booking, staffList) : [];

  // Status card (non-pending bookings): copy + colour both follow the status.
  const statusTone = ownerRequestStatusTone(booking.status);
  const statusCardStyle =
    statusTone === 'positive'
      ? styles.statusCardConfirmed
      : statusTone === 'negative'
        ? styles.statusCardCancelled
        : styles.statusCardNeutral;
  const statusCardTextStyle =
    statusTone === 'positive'
      ? styles.statusCardTextConfirmed
      : statusTone === 'negative'
        ? styles.statusCardTextCancelled
        : styles.statusCardTextNeutral;
  const statusCopyKey = ownerRequestStatusCopyKey(booking.status);
  
  const getStatusBadge = () => {
    const s = bookingStatus(booking.status);
    const label = bookingStatusLabel(booking.status, lang);
    if (s === 'pending')
      return <View style={styles.badgePending}><Text style={styles.badgePendingText}>{label}</Text></View>;
    if (s === 'confirmed' || s === 'in_progress')
      return <View style={styles.badgeConfirmed}><Text style={styles.badgeConfirmedText}>{label}</Text></View>;
    if (s === 'completed')
      return <View style={styles.badgeConfirmed}><Text style={styles.badgeConfirmedText}>{label}</Text></View>;
    if (s === 'cancelled')
      return <View style={styles.badgeCancelled}><Text style={styles.badgeCancelledText}>{label}</Text></View>;
    return <View style={styles.badgeDefault}><Text style={styles.badgeDefaultText}>{label}</Text></View>;
  };

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={goBackToCalendar}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('bookingRequestTitle')}</Text>
        {getStatusBadge()}
      </View>

      <ScrollView style={styles.scrollContent} contentContainerStyle={styles.scrollInner}>
        {bookingStatus(booking.status) === 'pending' && (
          <View style={styles.alertBanner}>
            <Text style={styles.alertBannerTitle}>{t('bookingRequestAlert')}</Text>
            <Text style={styles.alertBannerSub}>{t('bookingRequestAlertSub')}</Text>
          </View>
        )}

        {/* CLIENT CARD */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('bookingRequestClient')}</Text>
          
          <View style={styles.clientProfileRow}>
            <View style={styles.clientAvatar}>
              {booking.client?.avatarUrl ? (
                <Image source={{ uri: booking.client.avatarUrl }} style={styles.clientAvatarImage} />
              ) : (
                <Text style={styles.clientAvatarText}>
                  {booking.client.firstName?.[0] ?? ''}{booking.client.lastName?.[0] ?? ''}
                </Text>
              )}
            </View>
            <View style={styles.clientInfoCol}>
              <Text style={styles.clientName}>{booking.client.firstName} {booking.client.lastName[0]}.</Text>
              <View style={styles.locationRow}>
                <Feather name="map-pin" size={fontSizes.sm} color={colors.textSecondary} />
                <Text style={styles.locationText}>
                  {getBookingLocation(booking, 'provider', {
                    tNote: t('bookingLocationAfterAccepting'),
                    tNotProvided: t('bookingLocationNoAddress'),
                    tAtYourStudio: t('bookingLocationAtProviderStudio'),
                  }).displayLines[0]}
                </Text>
              </View>
              <Text style={styles.bookingsCount}>{t('bookingRequestPrevious')}: {booking.client.totalBookings || 0}</Text>
            </View>
          </View>

          <View style={styles.actionButtonsRow}>
            <TouchableOpacity style={styles.actionBtn} onPress={handleMessage}>
              <Feather name="message-circle" size={fontSizes.lg} color={colors.primary} style={styles.actionBtnIcon} />
              <Text style={styles.actionBtnText}>{t('profileMessage')}</Text>
            </TouchableOpacity>
            <View style={{ width: spacing.md }} />
            <TouchableOpacity style={styles.actionBtn} onPress={handleCall}>
              <Feather name="phone" size={fontSizes.lg} color={colors.primary} style={styles.actionBtnIcon} />
              <Text style={styles.actionBtnText}>{t('appointmentsCall')}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* DETAILS CARD */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('appointmentsDetail')}</Text>

          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t('bookingServices')}</Text>
            <Text style={styles.detailValue}>{booking.services?.map((service) => service.name).join(', ')}</Text>
          </View>

          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t('appointmentsDate')}</Text>
            <View style={styles.detailValueRow}>
              <Feather name="calendar" size={fontSizes.sm} color={colors.textPrimary} style={{ marginRight: spacing.xxs }} />
              <Text style={styles.detailValue}>{dateStr} · </Text>
              <Feather name="clock" size={fontSizes.sm} color={colors.textPrimary} style={{ marginRight: spacing.xxs }} />
              <Text style={styles.detailValue}>{timeStr}{t('timeSuffix')}</Text>
            </View>
          </View>

          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t('appointmentsDuration')}</Text>
            <Text style={styles.detailValue}>
              {(() => {
                const totalMinutes = (booking.services || []).reduce((sum, s) => sum + (s.durationMin || 0), 0);
                const h = Math.floor(totalMinutes / 60);
                const m = totalMinutes % 60;
                if (h > 0 && m > 0) return `${h} ${t('appointmentsHours')} ${m} ${t('appointmentsMinutes')}`;
                if (h > 0) return `${h} ${t('appointmentsHours')}`;
                return `${m} ${t('appointmentsMinutes')}`;
              })()}
            </Text>
          </View>

          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>{t('bookingRequestLocation')}</Text>
            {(() => {
              const loc = getBookingLocation(booking, 'provider', {
                tNote: t('bookingLocationAfterAccepting'),
                tNotProvided: t('bookingLocationNoAddress'),
                tAtYourStudio: t('bookingLocationAtProviderStudio'),
              });
              return (
                <View style={{ flex: 2, alignItems: 'flex-end' }}>
                  {loc.displayLines.map((line, i) => (
                    <Text
                      key={i}
                      style={{
                        fontFamily: fonts.bodyMedium,
                        fontSize: fontSizes.sm,
                        color: colors.textPrimary,
                        textAlign: 'right',
                      }}
                    >
                      {line}
                    </Text>
                  ))}
                </View>
              );
            })()}
          </View>

          <View style={styles.divider} />

          <View style={styles.detailRow}>
            <Text style={styles.totalLabel}>{t('appointmentsTotalPrice')}</Text>
            <Text style={styles.totalValue}>€{formatAmount(booking.totalPrice, lang)}</Text>
          </View>
        </View>

        {/* TEAM PERSON (team mode only) */}
        {setup.teamMode && (
          <View style={styles.card}>
            <View style={styles.personHeaderRow}>
              <View style={styles.personHeaderTextWrap}>
                <Text style={styles.cardTitle}>{t('ownerBookPersonLabel')}</Text>
                <Text style={styles.personHint}>
                  {booking.requestedStaffId ? t('ownerBookWishBadge') : t('ownerBookNoPreference')}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.personChangeBtn}
                onPress={() => {
                  setPersonError(null);
                  setShowPersonSheet(true);
                }}
                accessibilityRole="button"
              >
                <Text style={styles.personChangeBtnText}>{t('ownerBookChangePerson')}</Text>
              </TouchableOpacity>
            </View>

            {eligibleStaff.length === 0 ? (
              <Text style={styles.personEmpty}>{t('ownerBookNoPreference')}</Text>
            ) : (
              <View accessibilityRole="radiogroup">
                {eligibleStaff.map((member) => {
                  const active = member.id === selectedStaffId;
                  const wish = isRequestedWish(booking, member.id);
                  return (
                    <TouchableOpacity
                      key={member.id}
                      style={[styles.personRow, active && styles.personRowActive]}
                      onPress={() => setSelectedStaffId(member.id)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={member.displayName}
                    >
                      <View style={[styles.personRadio, active && styles.personRadioActive]}>
                        {active ? <View style={styles.personRadioDot} /> : null}
                      </View>
                      <Text style={[styles.personName, active && styles.personNameActive]} numberOfLines={1}>
                        {member.displayName}
                      </Text>
                      {wish ? <Text style={styles.personWish}>{t('ownerBookWishBadge')}</Text> : null}
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {personError ? <Text style={styles.personErrorText}>{personError}</Text> : null}

            {selectedStaffId
              ? (() => {
                  const chosen = eligibleStaff.find((member) => member.id === selectedStaffId);
                  if (chosen?.isOwner) {
                    return <Text style={styles.personNote}>{t('ownerBookEmailOwner')}</Text>;
                  }
                  return (
                    <Text style={styles.personNote}>
                      {t('ownerBookEmailOther').replace('{name}', chosen?.displayName ?? '')}{' '}
                      {t('ownerBookClientSeesName').replace('{name}', booking.client?.firstName ?? '')}
                    </Text>
                  );
                })()
              : null}
          </View>
        )}

        {/* CLIENT NOTES */}
        {booking.clientNotes && (
          <View style={styles.notesCard}>
            <Text style={styles.notesLabel}>💬 {t('apptClientNote')}</Text>
            <Text style={styles.notesText}>{booking.clientNotes}</Text>
          </View>
        )}
      </ScrollView>

      {/* BOTTOM ACTIONS */}
      <View style={styles.bottomActions}>
        {bookingStatus(booking.status) === 'pending' ? (
          <>
            <TouchableOpacity style={styles.acceptBtn} onPress={handleAccept} disabled={isAccepting || isDeclining}>
              {isAccepting ? <ActivityIndicator color={colors.background} /> : <Text style={styles.acceptBtnText}>{t('bookingRequestAccept')}</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={styles.declineBtn} onPress={handleDecline} disabled={isAccepting || isDeclining}>
              {isDeclining ? <ActivityIndicator color={colors.error} /> : <Text style={styles.declineBtnText}>{t('bookingRequestDecline')}</Text>}
            </TouchableOpacity>
          </>
        ) : (
          <View style={[styles.statusCard, statusCardStyle]}>
            <Text style={[styles.statusCardText, statusCardTextStyle]}>
              {statusCopyKey ? t(statusCopyKey) : bookingStatusLabel(booking.status, lang)}
            </Text>
          </View>
        )}
      </View>

      <ReassignSheet
        visible={showPersonSheet}
        clientName={`${booking.client?.firstName ?? ''} ${booking.client?.lastName?.charAt(0) ?? ''}.`.trim()}
        clientFirstName={booking.client?.firstName ?? ''}
        serviceLabel={(booking.services ?? []).map((service) => service.name).join(', ')}
        dateLabel={dateStr}
        timeRange={timeStr}
        requestedStaffName={
          booking.requestedStaffId
            ? staffList.find((member) => member.id === booking.requestedStaffId)?.displayName ?? null
            : null
        }
        people={eligibleStaff.map((member) => ({
          id: member.id,
          displayName: member.displayName,
          isOwner: member.isOwner,
        }))}
        excludedNames={staffMissingBookedServices(booking, staffList).map(
          (member) => member.displayName,
        )}
        currentStaffId={selectedStaffId}
        applying={false}
        errorMessage={personError}
        onApply={(staffId) => {
          setSelectedStaffId(staffId);
          setPersonError(null);
          setShowPersonSheet(false);
        }}
        onClose={() => setShowPersonSheet(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.surfaceCard },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background },
  errorText: { fontFamily: fonts.body, color: colors.error, marginBottom: spacing.md },
  backButtonCenter: { padding: spacing.md, backgroundColor: colors.surface, borderRadius: borderRadius.sm },
  backButtonText: { fontFamily: fonts.bodyBold },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.background,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  backButton: { width: layout.iconButton, height: layout.iconButton, justifyContent: 'center' },
  headerTitle: { flex: 1, fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.primary },
  
  badgePending: { backgroundColor: colors.orangeLight, paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  badgePendingText: { color: colors.orange, fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },
  badgeConfirmed: { backgroundColor: colors.greenLight, paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  badgeConfirmedText: { color: colors.green, fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },
  badgeCancelled: { backgroundColor: colors.errorLightSolid, paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  badgeCancelledText: { color: colors.error, fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },
  badgeDefault: { backgroundColor: colors.surface, paddingHorizontal: spacing.xs, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs },
  badgeDefaultText: { color: colors.textMuted2, fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },

  scrollContent: { flex: 1 },
  scrollInner: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  alertBanner: {
    backgroundColor: colors.orangeLight,
    borderLeftWidth: spacing.xxs,
    borderLeftColor: colors.warningBorder,
    padding: spacing.md,
    borderRadius: borderRadius.sm,
    marginBottom: spacing.lg,
  },
  alertBannerTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.orange, marginBottom: spacing.xxxs },
  alertBannerSub: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  card: {
    backgroundColor: colors.background,
    borderRadius: borderRadius.md,
    padding: spacing.lg,
    marginBottom: spacing.lg,
    ...shadows.card,
    borderWidth: spacing.unit,
    borderColor: colors.surfaceAlt,
  },
  cardTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.primary, marginBottom: spacing.md },

  clientProfileRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.lg },
  clientAvatar: {
    width: layout.avatarMd,
    height: layout.avatarMd,
    borderRadius: layout.iconButton - spacing.xxxs,
    borderWidth: spacing.xxxs,
    borderColor: colors.gold,
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: spacing.md,
    overflow: 'hidden',
  },
  clientAvatarImage: {
    width: layout.headerHeight,
    height: layout.headerHeight,
    borderRadius: layout.iconButton - spacing.unit,
  },
  clientAvatarText: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary },
  clientInfoCol: { flex: 1 },
  clientName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.textPrimary, marginBottom: spacing.xxxs },
  locationRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xxxs },
  locationText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginLeft: spacing.xxs },
  bookingsCount: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  actionButtonsRow: { flexDirection: 'row' },
  actionBtn: {
    flex: 1,
    height: layout.iconButton,
    backgroundColor: colors.surface,
    borderRadius: borderRadius.pill,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionBtnIcon: { marginRight: spacing.xxxs + spacing.xxs },
  actionBtnText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.primary },

  detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: spacing.sm },
  detailLabel: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, flex: 1 },
  detailValue: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textPrimary, flex: 2, textAlign: 'right' },
  detailValueRow: { flexDirection: 'row', alignItems: 'center', flex: 2, justifyContent: 'flex-end' },
  
  divider: { height: spacing.unit, backgroundColor: colors.border, marginVertical: spacing.md },
  
  totalLabel: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  totalValue: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.primary },

  notesCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  notesLabel: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xxs },
  notesText: { fontFamily: fonts.body, fontStyle: 'italic', fontSize: fontSizes.sm, color: colors.textMuted },

  bottomActions: {
    padding: spacing.lg,
    backgroundColor: colors.background,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
  },
  acceptBtn: {
    backgroundColor: colors.coral,
    height: layout.buttonHeight,
    borderRadius: borderRadius.lg + borderRadius.xs + spacing.xxxs,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  acceptBtnText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.background },
  declineBtn: {
    height: layout.inputHeight,
    borderRadius: borderRadius.lg,
    borderWidth: spacing.unit,
    borderColor: colors.error,
    justifyContent: 'center',
    alignItems: 'center',
  },
  declineBtnText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.error },

  statusCard: {
    padding: spacing.md,
    borderRadius: borderRadius.sm,
    alignItems: 'center',
  },
  statusCardConfirmed: { backgroundColor: colors.greenLight },
  statusCardCancelled: { backgroundColor: colors.errorLightSolid },
  statusCardNeutral: { backgroundColor: colors.surface },
  statusCardText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm },
  statusCardTextConfirmed: { color: colors.green },
  statusCardTextCancelled: { color: colors.error },
  statusCardTextNeutral: { color: colors.textSecondary },

  personHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  personHeaderTextWrap: { flex: 1, marginRight: spacing.sm },
  personHint: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: -spacing.xs, marginBottom: spacing.md },
  personChangeBtn: {
    minHeight: layout.iconButton + spacing.xxs,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.primaryLight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  personChangeBtnText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.primary },
  personEmpty: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textTertiary, marginBottom: spacing.sm },
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.inputHeight + spacing.xxs,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.unit,
    borderColor: colors.border,
    backgroundColor: colors.background,
    marginBottom: spacing.sm,
  },
  personRowActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  personRadio: {
    width: spacing.lg,
    height: spacing.lg,
    borderRadius: borderRadius.full,
    borderWidth: spacing.unit + spacing.xxxs,
    borderColor: colors.borderStrong,
    justifyContent: 'center',
    alignItems: 'center',
  },
  personRadioActive: { borderColor: colors.coral },
  personRadioDot: { width: spacing.sm, height: spacing.sm, borderRadius: borderRadius.full, backgroundColor: colors.coral },
  personName: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textPrimary, marginLeft: spacing.sm },
  personNameActive: { color: colors.primary },
  personWish: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.xs, color: colors.coral, marginLeft: spacing.xs },
  personErrorText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.error, marginBottom: spacing.sm },
  personNote: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: spacing.xs },
});
