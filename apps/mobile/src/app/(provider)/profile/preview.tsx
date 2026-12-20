import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Image, Dimensions, SafeAreaView, Platform } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Feather, FontAwesome5 } from '@expo/vector-icons';
import { colors, fonts, fontSizes, lineHeights, spacing, borderRadius, shadows, layout } from '../../../theme';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { IdentityVerifiedBadge } from '../../../components/IdentityVerifiedBadge';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiJson } from '@/services/apiClient';
import { formatRating, formatReviewCount, formatReviewDate } from '@/utils/format';
import { cancellationWindowHours } from '@/utils/cancellationWindow';
import { formatAbsenceRange } from '../../../utils/teamFormat';
import type { PublicTeamMember } from '../../../types/team';
const { width } = Dimensions.get('window');

// Design screen 16 initials palette — theme tokens only, cycled per person.
const TEAM_AVATAR_PALETTE = [
  { bg: colors.primaryLight, fg: colors.primary },
  { bg: colors.tealLight, fg: colors.teal },
  { bg: colors.orangeLight, fg: colors.orange },
  { bg: colors.infoLight, fg: colors.blue },
];

const initialOf = (name?: string | null): string => (name?.trim().charAt(0) || '?').toUpperCase();

const safeDistance = (val: any): string => {
  const n = Number(val);
  return Number.isFinite(n) ? `${n.toFixed(1)} km` : '';
};

const safeNumber = (val: any): number => {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
};

export default function ProfilePreviewScreen() {
  const router = useRouter();
  const { lang, t } = useLanguage();

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);

  const [provider, setProvider] = useState<any>(null);
  const [services, setServices] = useState<any[]>([]);
  const [portfolio, setPortfolio] = useState<any[]>([]);
  const [reviews, setReviews] = useState<any[]>([]);
  // Public profile shape (`GET /providers/:id`) — only it carries teamMode/team.
  const [publicProfile, setPublicProfile] = useState<{ teamMode?: boolean | null; team?: PublicTeamMember[] | null } | null>(null);

  const [activeTab, setActiveTab] = useState<'overview' | 'services' | 'team' | 'gallery' | 'reviews'>('overview');
  const tabs: Array<{ key: typeof activeTab; label: string }> = [
    { key: 'overview', label: t('profileTabOverview') },
    { key: 'services', label: t('profileTabServices') },
  ];
  // Team tab appears only when the public preview says the provider runs in team mode.
  if (publicProfile?.teamMode === true) {
    tabs.push({ key: 'team', label: t('teamClientTabTeam') });
  }
  tabs.push(
    { key: 'gallery', label: t('profileTabGallery') },
    { key: 'reviews', label: t('profileTabReviews') },
  );

  const hasLoadedRef = useRef(false);

  const loadData = useCallback(async (isSilent = false) => {
    try {
      if (!isSilent) setIsLoading(true);
      setErrorVisible(false);
      setErrorStatus(undefined);

      const meData = await apiJson<any>('/providers/me', { auth: true, timeoutMs: 20000, retryCount: 1 });
      
      // Use provider data directly from /providers/me response
      setProvider(meData);

      // Provider preview should mirror the public customer-facing profile.
      const [servRes, portRes, revRes] = await Promise.all([
        apiJson<any>(`/providers/${meData.id}/services`, { timeoutMs: 20000, retryCount: 1 }),
        apiJson<any>(`/providers/${meData.id}/portfolio`, { timeoutMs: 20000, retryCount: 1 }),
        apiJson<any>(`/providers/${meData.id}/reviews`, { timeoutMs: 20000, retryCount: 1 }),
      ]);

      const servArr = servRes?.data ?? servRes ?? [];
      setServices(Array.isArray(servArr) ? servArr : []);

      const portArr = portRes?.data ?? portRes ?? [];
      setPortfolio(
        (Array.isArray(portArr) ? portArr : []).filter((i: any) => i.imageUrl || i.url),
      );

      const revArr = revRes?.data ?? revRes ?? [];
      setReviews(Array.isArray(revArr) ? revArr : []);

      // teamMode + team live on the public profile response, not on the
      // /providers/me entity. A failed read must not silently hide the Team
      // tab: keep the last-known profile and surface the banner for a retry —
      // only a successful `teamMode: false` hides the tab.
      try {
        const pubRes = await apiJson<any>(`/providers/${meData.id}`, { timeoutMs: 20000, retryCount: 1 });
        setPublicProfile(pubRes?.data ?? pubRes ?? null);
      } catch (pubError: any) {
        setErrorStatus(pubError?.status ?? pubError?.response?.status);
        setErrorMessage(pubError?.message ?? t('errorUnknown'));
        setErrorVisible(true);
      }

      hasLoadedRef.current = true;
    } catch (e: any) {
      setErrorStatus(e?.status ?? e?.response?.status);
      setErrorMessage(e?.message ?? t('errorUnknown'));
      setErrorVisible(true);
    } finally {
      if (!isSilent) setIsLoading(false);
    }
  }, [t]);

  useFocusEffect(
    useCallback(() => {
      loadData(hasLoadedRef.current);
    }, [loadData])
  );

  // A refresh that turns team mode off must not leave the (then hidden) Team tab selected.
  useEffect(() => {
    if (activeTab === 'team' && publicProfile?.teamMode !== true) {
      setActiveTab('overview');
    }
  }, [publicProfile?.teamMode, activeTab]);

  const coverImage = portfolio && portfolio.length > 0 ? portfolio[0].imageUrl || portfolio[0].url : null;

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </View>
    );
  }

  if (!provider) {
    return (
      <View style={styles.loadingContainer}>
        <GermanErrorBanner visible={errorVisible} statusCode={errorStatus} message={errorMessage || t('errorUnknown')} actionLabel={t('appointmentsRetry')} onAction={() => loadData(false)} />
      </View>
    );
  }

  // Derived properties safely extracted
  const avgRating = formatRating(provider.avgRating, t('newLabel'));
  const distance = safeDistance(provider.distanceKm);
  const totalReviews = safeNumber(provider.totalReviews);
  const specialisationTags = Array.isArray(provider.specialisationTags)
    ? provider.specialisationTags
    : Array.isArray(provider.specializations)
      ? provider.specializations
      : [];
  const teamMembers: PublicTeamMember[] = Array.isArray(publicProfile?.team) ? publicProfile.team : [];

  return (
    <SafeAreaView style={styles.safeContainer}>
      {/* PREVIEW BANNER (Sticky Top) */}
      <View style={styles.previewBanner}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={styles.bannerBackButton}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={fontSizes.xl} color={colors.background} />
        </TouchableOpacity>
        <Text style={styles.bannerText}>
          {t('previewBanner')} {(provider.businessName?.charAt(0) ?? 'P')}
        </Text>
        <View style={styles.bannerIcon}>
          <FontAwesome5 
            name="heart" 
            solid={false}
            size={fontSizes.md} 
            color={colors.background}
          />
        </View>
        <TouchableOpacity onPress={() => router.push('/(provider)/profile/edit')}>
          <Text style={styles.bannerAction}>{t('previewEdit')}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: spacing.xxxxxl }}>
        
        {/* HERO SECTION */}
        <View style={styles.heroContainer}>
          {coverImage ? (
            <Image source={{ uri: coverImage }} style={styles.heroImage} />
          ) : (
            <View style={styles.heroImagePlaceholder}>
              <Feather name="image" size={layout.iconButton} color={colors.textTertiary} />
            </View>
          )}

          {/* Avatar Overlap */}
          <View style={styles.avatarWrapper}>
            {provider.avatarUrl ? (
              <Image source={{ uri: provider.avatarUrl }} style={styles.avatarImage} />
            ) : (
              <View style={[styles.avatarImage, styles.avatarPlaceholder]}>
                <Text style={styles.avatarText}>{provider.businessName?.charAt(0) || 'P'}</Text>
              </View>
            )}
          </View>
        </View>

        {/* PROVIDER INFO */}
        <View style={styles.infoSection}>
          <Text style={styles.businessName}>{provider.businessName || t('providerGeneric')}</Text>
          {/* /providers/me returns the provider entity, so verification is derived from the timestamp. */}
          {provider.identityVerifiedAt != null && (
            <View style={styles.verifiedBadgeRow}>
              <IdentityVerifiedBadge size="md" />
            </View>
          )}
          <View style={styles.statsRow}>
            <FontAwesome5 name="star" solid size={fontSizes.sm} color={colors.gold} />
            <Text style={styles.statsText}>{avgRating} ({formatReviewCount(provider.totalReviews || 0, lang)})</Text>
          </View>
          <View style={styles.locationRow}>
            <Feather name="map-pin" size={fontSizes.sm} color={colors.textSecondary} />
            <Text style={styles.locationText}>{provider.city || t('notAvailable')} {distance ? `• ${distance}` : ''}</Text>
          </View>
        </View>

        <GermanErrorBanner visible={errorVisible} statusCode={errorStatus} message={errorMessage} actionLabel={t('appointmentsRetry')} onAction={loadData} />

        {/* TABS HEADER */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabsContainer}>
          {tabs.map((tab) => (
            <TouchableOpacity key={tab.key} style={[styles.tabButton, activeTab === tab.key && styles.tabActive]} onPress={() => setActiveTab(tab.key)}>
              <Text style={[styles.tabText, activeTab === tab.key && styles.tabTextActive]}>{tab.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* TABS CONTENT */}
        <View style={styles.tabContentContainer}>
          {activeTab === 'overview' && (
            <View>
              {provider.bio && <Text style={styles.bioText}>{provider.bio}</Text>}
              
              <Text style={styles.sectionHeader}>{t('profileSpecialisations')}</Text>
              <View style={styles.tagsRow}>
                {specialisationTags.length > 0 ? specialisationTags.map((tag: string, idx: number) => (
                  <View key={idx} style={styles.tagChip}>
                    <Text style={styles.tagText}>{tag}</Text>
                  </View>
                )) : (Array.isArray(services) ? services.slice(0, 6) : []).map((s: any, idx: number) => (
                  <View key={idx} style={styles.tagChip}>
                    <Text style={styles.tagText}>{s.name}</Text>
                  </View>
                ))}
                {specialisationTags.length === 0 && services.length === 0 && (
                  <Text style={styles.emptyText}>{t('profileNoSpecialisations')}</Text>
                )}
              </View>

              <Text style={styles.sectionHeader}>{t('profileInfo')}</Text>
              <View style={styles.infoRow}>
                <Feather name="map-pin" size={fontSizes.md} color={colors.textSecondary} />
                <Text style={styles.infoText}>{provider.city || t('countryDefault')}</Text>
              </View>
              <View style={styles.infoRow}>
                <FontAwesome5 name="star" solid size={fontSizes.sm} color={colors.gold} />
                <Text style={styles.infoText}>{avgRating} ({formatReviewCount(provider.totalReviews || 0, lang)})</Text>
              </View>
              <View style={styles.infoRow}>
                <Feather name="clock" size={fontSizes.md} color={colors.textSecondary} />
                <Text style={styles.infoText}>{t('profileResponseTime')} {provider.responseTime || t('responseTimeDefault')}</Text>
              </View>

              <Text style={[styles.sectionHeader, { marginTop: spacing.xl }]}>{t('profileCancellation')}</Text>
              <Text style={styles.policyText}>{t('freeCancellationUntil').replace('{hours}', String(cancellationWindowHours(provider.cancellationPolicy)))}</Text>
            </View>
          )}

          {activeTab === 'services' && (
            <View>
              {(Array.isArray(services) ? services : []).map((service, idx) => (
                <View key={idx} style={styles.serviceCard}>
                  <View style={styles.serviceInfo}>
                    <Text style={styles.serviceName}>{service.name}</Text>
                    <Text style={styles.serviceDetail}>{service.durationMin || service.duration} {t('appointmentsMinutes')}</Text>
                    <Text style={styles.servicePrice}>€ {service.price}</Text>
                  </View>
                  <TouchableOpacity style={styles.selectButton} onPress={() => {}}>
                    <Text style={styles.selectButtonText}>{t('profileSelectService')}</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {services.length === 0 && <Text style={styles.emptyText}>{t('profileNoServices')}</Text>}
            </View>
          )}

          {activeTab === 'team' && (
            teamMembers.length === 0 ? (
              <Text style={styles.emptyText}>{t('teamClientNoTeamAvailable')}</Text>
            ) : (
              <View style={styles.teamList}>
                {teamMembers.map((member, index) => {
                  const palette = TEAM_AVATAR_PALETTE[index % TEAM_AVATAR_PALETTE.length];
                  return (
                    <View key={member.id} style={styles.teamCard}>
                      <View style={[styles.teamAvatar, { backgroundColor: palette.bg }]}>
                        <Text style={[styles.teamAvatarText, { color: palette.fg }]}>{initialOf(member.displayName)}</Text>
                      </View>
                      <View style={styles.teamInfo}>
                        <Text style={styles.teamName} numberOfLines={1}>{member.displayName}</Text>
                        {member.serviceNames && member.serviceNames.length > 0 && (
                          <Text style={styles.teamServices} numberOfLines={2}>{member.serviceNames.join(', ')}</Text>
                        )}
                      </View>
                      {member.absence && (
                        <View style={styles.absenceBadge}>
                          <Feather name="slash" size={fontSizes.xs} color={colors.warningIcon} />
                          <Text style={styles.absenceBadgeText} numberOfLines={1}>
                            {t('teamClientNotAvailable').replace('{range}', formatAbsenceRange(member.absence, lang))}
                          </Text>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )
          )}

          {activeTab === 'gallery' && (
            <View style={styles.galleryGrid}>
              {(Array.isArray(portfolio) ? portfolio : []).map((img: any, idx: number) => (
                <View key={idx} style={styles.galleryImageContainer}>
                  <Image source={{ uri: img.imageUrl || img.url }} style={styles.galleryImage} />
                </View>
              ))}
              {portfolio.length === 0 && <Text style={styles.emptyText}>{t('profileNoPhotos')}</Text>}
            </View>
          )}

          {activeTab === 'reviews' && (
            <View>
              <View style={styles.overallRatingBox}>
                <Text style={styles.overallRatingNumber}>{avgRating}</Text>
                <View style={styles.overallStars}>
                  {[1,2,3,4,5].map(s => <FontAwesome5 key={s} name="star" solid size={fontSizes.md} color={s <= Math.round(safeNumber(provider.avgRating)) ? colors.gold : colors.border} style={{marginHorizontal: spacing.xxxs}} />)}
                </View>
                <Text style={styles.totalReviewsText}>{t('reviewBased')} {formatReviewCount(totalReviews, lang)}</Text>
              </View>

              {(Array.isArray(reviews) ? reviews : []).map((rev, idx) => (
                <View key={idx} style={styles.reviewCard}>
                  <View style={styles.reviewHeader}>
                    <View style={styles.reviewerAvatar}>
                      <Text style={styles.reviewerAvatarText}>{rev.clientName?.charAt(0) || 'K'}</Text>
                    </View>
                    <View style={styles.reviewerInfo}>
                      <Text style={styles.reviewerName}>{rev.clientName || t('clientNameDefault')}</Text>
                      <View style={{flexDirection: 'row'}}>{[...Array(rev.rating || 5)].map((_, i) => <FontAwesome5 key={i} name="star" solid size={fontSizes.xxs} color={colors.gold} />)}</View>
                    </View>
                    <Text style={styles.reviewDate}>{formatReviewDate(rev.createdAt, lang)}</Text>
                  </View>
                  {rev.serviceName && (
                    <View style={styles.serviceChip}>
                      <Text style={styles.serviceChipText}>• {rev.serviceName}</Text>
                    </View>
                  )}
                  <Text style={styles.reviewComment}>{rev.comment}</Text>
                  {(rev.providerResponse || rev.response) && (
                    <View style={styles.responseBox}>
                      <Text style={styles.responseLabel}>{t('myReviewsResponse')}</Text>
                      <Text style={styles.responseText}>{rev.providerResponse || rev.response}</Text>
                    </View>
                  )}
                </View>
              ))}
              {reviews.length === 0 && <Text style={styles.emptyText}>{t('profileNoReviews')}</Text>}
            </View>
          )}
        </View>
      </ScrollView>

      {/* BOTTOM BAR (Greyed out) */}
      <View style={styles.bottomBar}>
        <TouchableOpacity style={styles.disabledButton} activeOpacity={1}>
          <Text style={styles.disabledButtonText}>{t('previewBookDisabled')}</Text>
          <Text style={styles.disabledButtonSub}>{t('previewNote')}</Text>
        </TouchableOpacity>
      </View>

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  loadingContainer: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  
  previewBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    paddingTop: Platform.OS === 'android' ? spacing.xl : 0,
    ...shadows.card,
    zIndex: 10,
  },
  bannerBackButton: { padding: spacing.xs },
  bannerText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.background, flex: 1, textAlign: 'center' },
  bannerAction: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.background, padding: spacing.xs },
  bannerIcon: { padding: spacing.xs },

  heroContainer: { height: layout.heroHeight, position: 'relative', marginBottom: spacing.xxl + spacing.xxxs },
  heroImage: { width: '100%', height: '100%', resizeMode: 'cover' },
  heroImagePlaceholder: { width: '100%', height: '100%', backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  avatarWrapper: { position: 'absolute', bottom: -spacing.xxl, alignSelf: 'center', width: layout.avatarLg, height: layout.avatarLg, borderRadius: layout.avatarMd - spacing.xs, borderWidth: spacing.xxs, borderColor: colors.gold, backgroundColor: colors.surface, padding: spacing.xxxs, ...shadows.card },
  avatarImage: { width: '100%', height: '100%', borderRadius: layout.avatarMd - spacing.lg },
  avatarPlaceholder: { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.heading, fontSize: fontSizes.hero, color: colors.primary },
  
  infoSection: { alignItems: 'center', paddingHorizontal: spacing.xl, marginBottom: spacing.lg },
  verifiedBadgeRow: { marginBottom: spacing.xs },
  businessName: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary, marginBottom: spacing.xs, textAlign: 'center' },
  statsRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xs },
  statsText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary, marginLeft: spacing.sm },
  locationRow: { flexDirection: 'row', alignItems: 'center' },
  locationText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginLeft: spacing.xxs },

  tabsScroll: { flexGrow: 0, borderBottomWidth: spacing.unit, borderBottomColor: colors.border },
  tabsContainer: { paddingHorizontal: spacing.lg, gap: spacing.md },
  tabButton: { paddingBottom: spacing.sm, paddingHorizontal: spacing.sm, borderBottomWidth: spacing.xxxs, borderBottomColor: 'transparent' },
  tabActive: { borderBottomColor: colors.primary },
  tabText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textSecondary },
  tabTextActive: { color: colors.primary, fontFamily: fonts.bodyBold },
  
  tabContentContainer: { padding: spacing.lg },
  bioText: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textSecondary, lineHeight: spacing.lg - spacing.xxxs, marginBottom: spacing.xl },
  sectionHeader: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.textPrimary, marginBottom: spacing.md },
  tagsRow: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.xl },
  tagChip: { backgroundColor: colors.surface, borderRadius: borderRadius.sm, paddingVertical: spacing.xxs + spacing.xxxs, paddingHorizontal: spacing.sm, marginRight: spacing.sm, marginBottom: spacing.sm, borderWidth: spacing.unit, borderColor: colors.border },
  tagText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  policyText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xl },
  infoRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md, paddingLeft: spacing.xs },
  infoText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginLeft: spacing.sm },

  serviceCard: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: colors.surface, padding: spacing.lg, borderRadius: borderRadius.md, marginBottom: spacing.md, ...shadows.card },
  serviceInfo: { flex: 1 },
  serviceName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary, marginBottom: spacing.xxs },
  serviceDetail: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textTertiary, marginBottom: spacing.xxs },
  servicePrice: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  selectButton: { backgroundColor: colors.primaryLight, paddingVertical: spacing.xs, paddingHorizontal: spacing.md, borderRadius: borderRadius.sm },
  selectButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.primary },

  teamList: { gap: spacing.xs },
  teamCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: spacing.xxl + spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, backgroundColor: colors.surfaceCard, borderRadius: borderRadius.md, ...shadows.card },
  teamAvatar: { width: layout.avatarSm, height: layout.avatarSm, borderRadius: borderRadius.full, alignItems: 'center', justifyContent: 'center' },
  teamAvatarText: { fontFamily: fonts.heading, fontSize: fontSizes.md },
  teamInfo: { flex: 1, gap: spacing.xxxs },
  teamName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  teamServices: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  absenceBadge: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, backgroundColor: colors.orangeLight, borderRadius: borderRadius.sm, paddingVertical: spacing.xxxs, paddingHorizontal: spacing.xs },
  absenceBadgeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xs, color: colors.warningIcon },

  galleryGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  galleryImageContainer: { width: '48%', height: width * 0.48, borderRadius: borderRadius.md, overflow: 'hidden', marginBottom: spacing.md },
  galleryImage: { width: '100%', height: '100%', resizeMode: 'cover' },

  overallRatingBox: { alignItems: 'center', backgroundColor: colors.surface, padding: spacing.xl, borderRadius: borderRadius.md, marginBottom: spacing.xl, ...shadows.card },
  overallRatingNumber: { fontFamily: fonts.heading, fontSize: layout.inputHeight, color: colors.primary },
  overallStars: { flexDirection: 'row', marginBottom: spacing.sm },
  totalReviewsText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  reviewCard: { backgroundColor: colors.surface, padding: spacing.lg, borderRadius: borderRadius.md, marginBottom: spacing.md, ...shadows.card },
  reviewHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md },
  reviewerAvatar: { width: layout.iconButton, height: layout.iconButton, borderRadius: borderRadius.pill, backgroundColor: colors.border, alignItems: 'center', justifyContent: 'center', marginRight: spacing.md },
  reviewerAvatarText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textSecondary },
  reviewerInfo: { flex: 1 },
  reviewerName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textPrimary, marginBottom: spacing.xxxs },
  reviewDate: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textTertiary },
  reviewComment: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, lineHeight: lineHeights.sm },
  serviceChip: { backgroundColor: colors.surface, paddingHorizontal: spacing.s, paddingVertical: spacing.xxs, borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs, alignSelf: 'flex-start', marginBottom: spacing.sm },
  serviceChipText: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textSecondary },
  responseBox: {
    backgroundColor: colors.coralTintAlt,
    borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs,
    padding: spacing.sm,
    marginTop: spacing.md,
    borderWidth: spacing.unit,
    borderColor: colors.coral,
  },
  responseLabel: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xs, color: colors.textPrimary, marginBottom: spacing.xxs },
  responseText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textMuted, lineHeight: spacing.l },

  emptyText: { fontFamily: fonts.body, fontSize: fontSizes.md, color: colors.textTertiary, textAlign: 'center', marginTop: spacing.xl },

  bottomBar: {
    padding: spacing.lg,
    paddingBottom: Platform.OS === 'ios' ? spacing.xl : spacing.lg,
    backgroundColor: colors.background,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
  },
  disabledButton: {
    backgroundColor: colors.borderStrong,
    borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs,
    height: layout.buttonHeight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  disabledButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textSecondary },
  disabledButtonSub: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textSecondary, marginTop: spacing.xxxs },
});
