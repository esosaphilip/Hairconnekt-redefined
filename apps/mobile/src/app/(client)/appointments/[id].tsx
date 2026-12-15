import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, SafeAreaView, Image, ActivityIndicator, Linking, Platform, ActionSheetIOS, Alert } from 'react-native';
import { useFocusEffect, useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { mapHttpError } from '../../../utils/error-messages';
import { bookingStatus } from '../../../utils/booking-status';
import { formatAmount, formatBookingTime } from '../../../utils/format';
import { useLanguage } from '@/contexts/LanguageContext';
import { debugError, debugLog } from '@/utils/logger';
import { apiJson, getApiMessage } from '@/services/apiClient';
import { tokenStorage } from '../../../utils/token-storage';
import { API } from '../../../utils/api';
import { getBookingLocation } from '@/utils/bookingLocation';
import { openDirections } from '@/utils/openDirections';
import { bookingStaffDisplay } from '@/utils/teamClient';
import type { ProviderType } from '@hairconnekt/types';

export default function AppointmentDetails() {
  const router = useRouter();
  const { id } = useLocalSearchParams();
  const { t, lang } = useLanguage();
  const locale = lang === 'en' ? 'en-US' : 'de-DE';
  
  const [booking, setBooking] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const fetchBookingDetails = useCallback(async () => {
    if (!id) return;
    try {
      setIsLoading(true);
      setErrorVisible(false);
      const data = await apiJson<any>(`/bookings/${id}`, { auth: true });
      setBooking(data);
    } catch (err: any) {
      const status = err?.status ?? err?.response?.status;
      const specific = getApiMessage(err?.body) ?? getApiMessage(err?.response?.data) ?? undefined;
      setErrorMessage(mapHttpError(status, specific, lang));
      setErrorVisible(true);
    } finally {
      setIsLoading(false);
    }
  }, [id, lang]);

  useFocusEffect(
    useCallback(() => {
      fetchBookingDetails();
    }, [fetchBookingDetails]),
  );

  const formatDate = (d: string) => {
    try {
      return new Date(d).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
    } catch {
      return d;
    }
  };

  const calculateDuration = () => {
    if (!booking?.services) return 0;
    return booking.services.reduce((acc: number, s: any) => acc + (s.durationMin || 0), 0);
  };

  const renderTimeline = () => {
    if (!booking) return null;
    
    const status = booking.status;
    const isPending = bookingStatus(status) === 'pending';
    const isConfirmed = bookingStatus(status) === 'confirmed' || bookingStatus(status) === 'in_progress' || bookingStatus(status) === 'completed';
    const isInProgress = bookingStatus(status) === 'in_progress' || bookingStatus(status) === 'completed';
    const isCompleted = bookingStatus(status) === 'completed';

    const renderNode = (reached: boolean, label: string, isLast: boolean) => (
      <View style={styles.timelineRow}>
        <View style={styles.timelineGraphic}>
          <View style={[styles.timelineCircle, reached ? styles.timelineCircleReached : styles.timelineCirclePending]}>
            <Feather name="check" size={fontSizes.sm} color={reached ? colors.surface : colors.textTertiary} />
          </View>
          {!isLast && <View style={[styles.timelineLine, reached ? styles.timelineLineReached : styles.timelineLinePending]} />}
        </View>
        <Text style={[styles.timelineLabel, reached ? styles.timelineLabelReached : styles.timelineLabelPending]}>{label}</Text>
      </View>
    );

    return (
      <View style={styles.timelineContainer}>
        {renderNode(isConfirmed, isPending ? t('statusPending') : t('statusConfirmed'), false)}
        {renderNode(isInProgress, t('statusInProgress'), false)}
        {renderNode(isCompleted, t('statusCompleted'), true)}
      </View>
    );
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={() => router.back()}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel={t('back')}
          >
            <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
          </TouchableOpacity>
          <Text style={styles.topBarTitle}>{t('appointmentsDetail')}</Text>
          <View style={{ width: layout.iconButton }} />
        </View>
        <ActivityIndicator size="large" color={colors.coral} style={styles.loader} />
      </SafeAreaView>
    );
  }

  if (!booking) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={() => router.back()}
            style={styles.backButton}
            accessibilityRole="button"
            accessibilityLabel={t('back')}
          >
            <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
          </TouchableOpacity>
          <Text style={styles.topBarTitle}>{t('appointmentsDetail')}</Text>
          <View style={{ width: layout.iconButton }} />
        </View>
        <GermanErrorBanner visible={true} message={errorMessage || t('appointmentsNotFound')} />
        <TouchableOpacity style={styles.retryButton} onPress={fetchBookingDetails}>
          <Text style={styles.retryButtonText}>{t('appointmentsRetry')}</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  const provider = booking.provider || {};
  const providerPhone: string | null = provider.phone ?? provider.user?.phone ?? null;
  const user = provider.user || {};
  const providerName = provider.businessName || (user.firstName ? `${user.firstName} ${user.lastName}` : t('providerGeneric'));
  const avatarUri = user.avatarUrl as string | undefined;
  const loc = getBookingLocation(booking, 'client', {
    tNote: t('bookingLocationAfterAccepting'),
    tNotProvided: t('bookingLocationNoAddress'),
    tAtYourAddress: t('bookingLocationMobileAtClient'),
  });

  // Team bookings surface the resolved member, or the "assigned by the salon" placeholder.
  const staffDisplay = bookingStaffDisplay({
    staff: booking.staff ?? null,
    provider: provider.providerType ? { providerType: provider.providerType as ProviderType } : null,
  });

  const openChat = async (providerUserId: string) => {
    if (!providerUserId) return;
    try {
      const token = await tokenStorage.getAccessToken();
      const res = await fetch(`${API}/chat/conversations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ recipientId: providerUserId }),
      });
      if (!res.ok) {
        debugLog(`Client appointment chat open failed status=${res.status}`);
        return;
      }
      const data = await res.json();
      const conversationId = data?.data?.id ?? data?.id;
      if (!conversationId) {
        debugLog('Client appointment chat open returned no conversation ID');
        return;
      }
      router.push(`/(shared)/chat/${conversationId}` as any);
    } catch (err) {
      debugError('Client appointment chat open failed', err);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.topBar}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xxl} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>{t('appointmentsDetail')}</Text>
        <View style={{ width: layout.iconButton }} />
      </View>

      <GermanErrorBanner visible={errorVisible} message={errorMessage} />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Timeline Section */}
        {renderTimeline()}

        {/* Provider Logic Card */}
        <View style={styles.card}>
          <View style={styles.providerHeader}>
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.providerAvatar} />
            ) : (
              <View style={[styles.providerAvatar, styles.providerAvatarFallback]}>
                <Feather name="user" size={fontSizes.xxxl} color={colors.textTertiary} />
              </View>
            )}
            <View style={styles.providerInfo}>
              <Text style={styles.providerName}>{providerName}</Text>
              {loc.displayLines.length > 0 && (
                <View style={styles.locationRow}>
                  <Feather name="map-pin" size={fontSizes.sm} color={colors.textSecondary} />
                  <View style={{ flex: 1, marginLeft: spacing.xxs }}>
                    {loc.displayLines.map((line: string, idx: number) => (
                      <Text key={idx} style={styles.locationText}>{line}</Text>
                    ))}
                  </View>
                </View>
              )}
            </View>
          </View>
          
          <View style={styles.providerActions}>
            <TouchableOpacity 
              style={styles.providerBtn} 
              onPress={() => openChat(provider.userId || provider.user?.id)}
            >
              <Feather name="message-circle" size={fontSizes.lg} color={colors.primary} />
              <Text style={styles.providerBtnText}>{t('profileMessage')}</Text>
            </TouchableOpacity>
            <View style={styles.btnDivider} />
            <TouchableOpacity 
              style={[styles.providerBtn, !providerPhone && { opacity: 0.4 }]}
              disabled={!providerPhone}
              onPress={() => {
                if (!providerPhone) return;
                if (Platform.OS === 'android') {
                  Linking.openURL(`tel:${providerPhone}`).catch((err) => {
                    debugError('Client appointment Android tel link failed', err);
                  });
                } else {
                  Linking.openURL(`tel:${providerPhone}`).catch((err) => {
                    debugError('Client appointment iOS tel link failed', err);
                  });
                }
              }}
            >
              <Feather name="phone" size={fontSizes.lg} color={colors.primary} />
              <Text style={styles.providerBtnText}>{t('appointmentsCall')}</Text>
            </TouchableOpacity>
            {loc.routeAddress !== null && (
              <>
                <View style={styles.btnDivider} />
                <TouchableOpacity
                  style={styles.providerBtn}
                  onPress={async () => {
                    if (!loc.routeAddress) return;
                    const showActionSheet = (opts: {
                      options: string[];
                      cancelButtonIndex?: number;
                      title?: string;
                    }): Promise<number> =>
                      new Promise((resolve) => {
                        ActionSheetIOS.showActionSheetWithOptions(opts, resolve);
                      });
                    await openDirections(loc.routeAddress, {
                      platform: Platform.OS as any,
                      canOpenURL: Linking.canOpenURL.bind(Linking),
                      openURL: Linking.openURL.bind(Linking),
                      showActionSheet,
                      alert: (title: string, msg: string) => Alert.alert(title, msg),
                      strings: {
                        appleMaps: t('directionsAppleMaps'),
                        googleMaps: t('directionsGoogleMaps'),
                        cancel: t('directionsCancel'),
                        errorTitle: t('directionsErrorTitle'),
                        errorMessage: t('directionsErrorBody'),
                      },
                    });
                  }}
                >
                  <Feather name="map-pin" size={fontSizes.lg} color={colors.primary} />
                  <Text style={styles.providerBtnText}>{t('appointmentsRoute')}</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>

        {/* Termininfo Card */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('appointmentsInfo')}</Text>
          
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('bookingServices')}</Text>
            <Text style={styles.infoValue}>{booking.services?.map((s: any) => s.name).join(', ')}</Text>
          </View>
          
          {staffDisplay.kind !== 'none' && (
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>{t('teamClientTeamMemberLabel')}</Text>
              <Text style={styles.infoValue}>
                {staffDisplay.kind === 'name' ? staffDisplay.name : t('teamClientAssignedToSalon')}
              </Text>
            </View>
          )}
          
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('appointmentsDate')}</Text>
            <View style={styles.dateValueRow}>
              <Feather name="calendar" size={fontSizes.sm} color={colors.textPrimary} style={styles.mr} />
              <Text style={styles.infoValue}>{formatDate(booking.scheduledDate)}</Text>
              <Text style={styles.infoValueDecorator}> • </Text>
              <Feather name="clock" size={fontSizes.sm} color={colors.textPrimary} style={styles.mr} />
              <Text style={styles.infoValue}>{formatBookingTime(booking.scheduledTime, lang)}</Text>
            </View>
          </View>
          
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('appointmentsDuration')}</Text>
            <Text style={styles.infoValue}>
              {(() => {
                const mins = calculateDuration();
                const h = Math.floor(mins / 60);
                const m = mins % 60;
                return h > 0 ? `${h} ${t('appointmentsHours')}${m > 0 ? ` ${m} ${t('appointmentsMinutes')}` : ''}` : `${m} ${t('appointmentsMinutes')}`;
              })()}
            </Text>
          </View>
          
          <View style={styles.divider} />
          
          <View style={styles.infoRow}>
            <Text style={styles.totalLabel}>{t('appointmentsTotalPrice')}</Text>
            <Text style={styles.totalValue}>€{formatAmount(booking.totalPrice, lang)}</Text>
          </View>
          
          <View style={styles.divider} />
          
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>{t('bookingNumber')}</Text>
            <Text style={styles.bookingNumber}>{booking.bookingNumber || 'HC-N/A'}</Text>
          </View>
        </View>

      </ScrollView>

      {/* Conditional Footer Rendering */}
      {(bookingStatus(booking.status) === 'pending' ||
        bookingStatus(booking.status) === 'confirmed') && (
        <View style={styles.footerContainer}>
          <TouchableOpacity
            style={styles.outlineBtn}
            onPress={() => router.push(
              `/(client)/appointments/reschedule/${booking.id}` 
            )}
          >
            <Text style={styles.outlineBtnText}>{t('appointmentsReschedule')}</Text>
          </TouchableOpacity>
          <TouchableOpacity 
            style={styles.textBtn}
            onPress={() => router.push(`/(client)/appointments/cancel/${booking.id}` as any)}
          >
            <Text style={styles.textBtnText}>{t('appointmentsCancel')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {booking.status === 'COMPLETED' && (
        <View style={styles.footerContainer}>
          <TouchableOpacity 
            style={styles.primaryBtn}
            onPress={async () => {
              const accessToken = await tokenStorage.getAccessToken();
              if (!accessToken) {
                const destination = `/(client)/review/${booking.id}`;
                router.push(`/(auth)/login?returnTo=${encodeURIComponent(destination)}` as any);
                return;
              }
              router.push(`/(client)/review/${booking.id}` as any);
            }}
          >
            <Text style={styles.primaryBtnText}>{t('appointmentsWriteReview')}</Text>
          </TouchableOpacity>
        </View>
      )}

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  loader: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  retryButton: { alignSelf: 'center', marginTop: spacing.lg, padding: spacing.md, backgroundColor: colors.coral, borderRadius: borderRadius.sm },
  retryButtonText: { color: colors.surface, fontFamily: fonts.bodyBold },
  mr: { marginRight: spacing.xxs },
  
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    height: layout.headerHeight,
  },
  backButton: { width: layout.iconButton, height: layout.iconButton, justifyContent: 'center', alignItems: 'flex-start' },
  topBarTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  
  scrollContent: { paddingBottom: spacing.xxxxxl },

  timelineContainer: {
    backgroundColor: colors.surfaceCard,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
    marginBottom: spacing.xl,
  },
  timelineRow: { flexDirection: 'row' },
  timelineGraphic: { alignItems: 'center', width: spacing.lg, marginRight: spacing.md },
  timelineCircle: { width: spacing.lg, height: spacing.lg, borderRadius: spacing.sm, justifyContent: 'center', alignItems: 'center', zIndex: 1 },
  timelineCircleReached: { backgroundColor: colors.green },
  timelineCirclePending: { backgroundColor: colors.border },
  timelineLine: { width: spacing.xxxs, height: layout.iconButton, position: 'absolute', top: spacing.lg },
  timelineLineReached: { backgroundColor: colors.green },
  timelineLinePending: { backgroundColor: colors.border },
  timelineLabel: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, marginTop: spacing.xxxs, height: layout.avatarMd },
  timelineLabelReached: { color: colors.textPrimary },
  timelineLabelPending: { color: colors.textSecondary },

  card: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.xl,
    padding: spacing.md,
    ...shadows.card,
    elevation: spacing.xxs,
  },
  providerHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md },
  providerAvatar: { width: layout.avatarMd, height: layout.avatarMd, borderRadius: layout.iconButton - spacing.xxxs, borderWidth: spacing.xxxs, borderColor: colors.gold, marginRight: spacing.md },
  providerAvatarFallback: { backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  providerInfo: { flex: 1 },
  providerName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.primary, marginBottom: spacing.xxs },
  locationRow: { flexDirection: 'row', alignItems: 'center' },
  locationText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary, marginLeft: spacing.xxs },
  
  providerActions: { flexDirection: 'row', backgroundColor: colors.surfaceCard, borderRadius: borderRadius.sm, height: layout.inputHeight },
  providerBtn: { flex: 1, flexDirection: 'row', justifyContent: 'center', alignItems: 'center' },
  btnDivider: { width: spacing.unit, backgroundColor: colors.border, height: '60%', alignSelf: 'center' },
  providerBtnText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.primary, marginLeft: spacing.xs },

  cardTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xl, color: colors.primary, marginBottom: spacing.lg },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: spacing.md },
  infoLabel: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary },
  infoValue: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textPrimary, maxWidth: '60%', textAlign: 'right' },
  dateValueRow: { flexDirection: 'row', alignItems: 'center' },
  infoValueDecorator: { color: colors.textTertiary, marginHorizontal: spacing.xxs },
  
  divider: { height: spacing.unit, backgroundColor: colors.border, marginVertical: spacing.sm, marginBottom: spacing.md },
  
  totalLabel: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  totalValue: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  bookingNumber: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  footerContainer: {
    padding: spacing.lg,
    paddingBottom: spacing.xl + spacing.l,
    backgroundColor: colors.surface,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
  },
  outlineBtn: {
    height: layout.buttonHeight,
    borderRadius: borderRadius.lg,
    borderWidth: spacing.unit,
    borderColor: colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  outlineBtnText: { fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.primary },
  textBtn: {
    height: layout.buttonHeight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  textBtnText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.error },
  primaryBtn: {
    height: layout.buttonHeight,
    backgroundColor: colors.coral,
    borderRadius: borderRadius.lg,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryBtnText: { fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.surface },
});
