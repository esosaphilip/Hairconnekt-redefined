import React, { useState, useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, SafeAreaView, SectionList, ActivityIndicator } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { colors, fonts, fontSizes, spacing, borderRadius, shadows, layout } from '../../../theme';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { mapHttpError } from '../../../utils/error-messages';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatAmount } from '@/utils/format';
import { ApiError, apiJson } from '@/services/apiClient';
import { tokenStorage } from '@/utils/token-storage';
import { listPublicStaff } from '@/services/teamService';
import { buildStepPlan } from '@/utils/teamClient';
import { useHardwareBack } from '@/hooks/useHardwareBack';

type BookingService = {
  id: string;
  name: string;
  category?: string | null;
  durationMinutes?: number | null;
  price?: number | string | null;
};

type ServiceSection = {
  title: string;
  data: BookingService[];
};

type ServicesResponse = BookingService[] | { data?: BookingService[] | null };

const normalizeParam = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value[0] ?? '' : value ?? '';

const extractServices = (payload: ServicesResponse): BookingService[] => {
  const services = Array.isArray(payload) ? payload : payload.data;
  return Array.isArray(services) ? services : [];
};

export default function ClientBookingServices() {
  const router = useRouter();
  const { providerId } = useLocalSearchParams<{ providerId: string }>();
  const { t, lang } = useLanguage();
  const providerIdValue = normalizeParam(providerId);

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToProvider = () => {
    router.push(`/(client)/provider/${providerIdValue}` as any);
  };
  useHardwareBack(goBackToProvider);

  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [errorVisible, setErrorVisible] = useState(false);
  const [sections, setSections] = useState<ServiceSection[]>([]);
  const [selectedServices, setSelectedServices] = useState<Map<string, BookingService>>(new Map());
  const [teamMode, setTeamMode] = useState(false);
  // The profile read is async — "Weiter" must wait for it so a fast tap can't send a team
  // salon down the classic flow (HAI-34). A failed read falls back to classic (loaded anyway).
  const [isModeLoaded, setIsModeLoaded] = useState(false);
  const [isRouting, setIsRouting] = useState(false);
  // A provider switch invalidates the previous mode read — only the latest one may set the mode.
  const modeRequestIdRef = useRef(0);

  useEffect(() => {
    // A new provider resets the mode, so "Weiter" waits for the fresh read of THIS provider.
    setTeamMode(false);
    setIsModeLoaded(false);
    if (providerIdValue) {
      void fetchServices();
      void fetchProviderMode();
    } else {
      setIsLoading(false);
      setIsModeLoaded(true);
    }
  }, [providerIdValue]);

  // Spec 1.0.7 §2 rule 8 — the person step only exists when the public profile says `teamMode`.
  const fetchProviderMode = async () => {
    const requestId = ++modeRequestIdRef.current;
    try {
      const profile = await apiJson<{ teamMode?: boolean }>(`/providers/${providerIdValue}`, {
        auth: false,
        retryCount: 1,
      });
      if (requestId !== modeRequestIdRef.current) return;
      setTeamMode(Boolean(profile?.teamMode));
    } catch {
      // A failed profile read must never block booking — fall back to the classic flow.
      if (requestId !== modeRequestIdRef.current) return;
      setTeamMode(false);
    } finally {
      if (requestId === modeRequestIdRef.current) setIsModeLoaded(true);
    }
  };

  const fetchServices = async () => {
    try {
      setIsLoading(true);
      setErrorVisible(false);
      const payload = await apiJson<ServicesResponse>(
        `/providers/${providerIdValue}/services`,
        {
          auth: true,
          retryCount: 1,
        },
      );
      const services = extractServices(payload);

      const serviceMap = new Map<string, BookingService[]>();
      services.forEach((service) => {
        const category = service.category?.trim() || 'Allgemein';
        if (!serviceMap.has(category)) {
          serviceMap.set(category, []);
        }
        serviceMap.get(category)?.push(service);
      });

      const newSections = Array.from(serviceMap.entries()).map(([title, data]) => ({
        title,
        data,
      }));

      setSections(newSections);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = error instanceof ApiError ? error.status : (error as any)?.status ?? (error as any)?.response?.status;
      if (msg.includes('No authentication token') || status === 401 || status === 403) {
        const destination = `/(client)/booking/services?providerId=${encodeURIComponent(providerIdValue)}`;
        router.replace(`/(auth)/login?returnTo=${encodeURIComponent(destination)}` as any);
        return;
      }
      setErrorMessage(mapHttpError(status, error instanceof Error ? error.message : undefined, lang));
      setErrorVisible(true);
    } finally {
      setIsLoading(false);
    }
  };

  const toggleService = (service: BookingService) => {
    const newMap = new Map(selectedServices);
    if (newMap.has(service.id)) {
      newMap.delete(service.id);
    } else {
      newMap.set(service.id, service);
    }
    setSelectedServices(newMap);
  };

  const totalSum = useMemo(() => {
    let sum = 0;
    selectedServices.forEach((service) => {
      sum += Number(service.price || 0);
    });
    return sum;
  }, [selectedServices]);

  const totalDuration = useMemo(() => {
    let sum = 0;
    selectedServices.forEach((service) => {
      sum += Number(service.durationMinutes || 0);
    });
    return sum;
  }, [selectedServices]);

  const serviceNames = useMemo(
    () => Array.from(selectedServices.values()).map((service) => service.name).join(', '),
    [selectedServices],
  );

  // Team providers add the person step → 5 steps; classic keeps today's 4.
  const totalSteps = teamMode ? 5 : 4;

  const handleNext = async () => {
    if (selectedServices.size === 0 || !providerIdValue || isRouting || !isModeLoaded) return;
    const serviceIds = Array.from(selectedServices.keys());
    const joinedIds = serviceIds.join(',');

    const commonParams = {
      providerId: providerIdValue,
      selectedServiceIds: joinedIds,
      totalPrice: totalSum.toFixed(2),
    };

    // Classic flow is unchanged apart from the serviceIds the next steps already carry.
    if (!teamMode) {
      router.push({ pathname: '/(client)/booking/datetime', params: commonParams });
      return;
    }

    // Team flow: the person step depends on who offers the selected services.
    try {
      setIsRouting(true);
      const staff = await listPublicStaff(providerIdValue, { serviceIds });
      const plan = buildStepPlan({ teamMode: true, offeringStaffIds: staff.map((s) => s.id) });

      const teamParams = {
        ...commonParams,
        serviceNames,
        totalDuration: String(totalDuration),
      };

      // Screen 18 — nobody offers this combination.
      if (plan.noneOffers) {
        router.push({
          pathname: '/(client)/booking/staff',
          params: { ...teamParams, noneOffers: '1', totalSteps: String(plan.totalSteps) },
        });
        return;
      }

      // Skip rule — exactly one person offers the services: go straight to step 3.
      if (plan.staffStepSkipped) {
        router.push({
          pathname: '/(client)/booking/datetime',
          params: {
            ...teamParams,
            teamMode: '1',
            totalSteps: String(plan.totalSteps),
            staffId: plan.skippedStaffId ?? '',
            staffName: staff.find((s) => s.id === plan.skippedStaffId)?.displayName ?? '',
          },
        });
        return;
      }

      // Screen 17 — choose a person.
      router.push({
        pathname: '/(client)/booking/staff',
        params: { ...teamParams, noneOffers: '0', totalSteps: String(plan.totalSteps) },
      });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      setErrorMessage(mapHttpError(status, undefined, lang));
      setErrorVisible(true);
    } finally {
      setIsRouting(false);
    }
  };

  const renderService = ({ item }: { item: BookingService }) => {
    const isSelected = selectedServices.has(item.id);
    return (
      <View style={[styles.serviceCard, isSelected && styles.serviceCardSelected]}>
        <View style={styles.serviceInfo}>
          <Text style={styles.serviceName}>{item.name}</Text>
          <Text style={styles.serviceDetail}>
            {item.durationMinutes
              ? `${item.durationMinutes / 60 >= 1 ? `${Math.floor(item.durationMinutes / 60)} ${t('appointmentsHours')} ` : ''}${item.durationMinutes % 60 > 0 ? `${item.durationMinutes % 60} ${t('appointmentsMinutes')}` : ''}`.trim()
              : t('notAvailable')}
          </Text>
        </View>
        <View style={styles.serviceAction}>
          <Text style={styles.servicePrice}>€{formatAmount(item.price, lang)}</Text>
          <TouchableOpacity 
            style={[styles.selectBtn, isSelected && styles.selectBtnSelected]}
            onPress={() => toggleService(item)}
            activeOpacity={0.7}
          >
            <Text style={[styles.selectBtnText, isSelected && styles.selectBtnTextSelected]}>
              {isSelected ? t('bookingSelected') : t('profileSelectService')}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const renderSectionHeader = ({ section: { title } }: { section: { title: string } }) => (
    <Text style={styles.sectionTitle}>{title}</Text>
  );

  return (
    <SafeAreaView style={styles.safeContainer}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={goBackToProvider}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('bookingSelectService')}</Text>
        <View style={{ width: layout.iconButton }} />
      </View>
      
      <View style={styles.stepIndicatorContainer}>
        <Text style={styles.stepText}>{t('bookingStep')} 1 {t('bookingOf')} {totalSteps}</Text>
        <View style={styles.stepBarRow}>
          {Array.from({ length: totalSteps }).map((_, index) => (
            <View
              key={index}
              style={[styles.stepSegment, index === 0 && styles.stepSegmentActive]}
            />
          ))}
        </View>
      </View>

      <GermanErrorBanner visible={errorVisible} message={errorMessage} />

      {isLoading ? (
        <ActivityIndicator size="large" color={colors.coral} style={{ marginTop: spacing.xxl }} />
      ) : sections.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>{t('bookingNoServices')}</Text>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.id}
          renderItem={renderService}
          renderSectionHeader={renderSectionHeader}
          contentContainerStyle={styles.listContent}
          stickySectionHeadersEnabled={false}
          showsVerticalScrollIndicator={false}
        />
      )}

      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <View>
            <Text style={styles.footerSummaryText}>{selectedServices.size} {t('bookingServices')} {t('bookingSelected')}</Text>
            <Text style={styles.footerTotalText}>
              {t('bookingTotal')}: €{formatAmount(totalSum, lang)}
            </Text>
          </View>
          <TouchableOpacity 
            style={[styles.nextButton, (selectedServices.size === 0 || isRouting || !isModeLoaded) && styles.nextButtonDisabled]} 
            onPress={() => void handleNext()}
            disabled={selectedServices.size === 0 || isRouting || !isModeLoaded}
          >
            <Text style={styles.nextButtonText}>{t('next')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, height: layout.headerHeight, borderBottomWidth: spacing.unit, borderBottomColor: colors.border },
  backButton: { width: layout.iconButton, alignItems: 'flex-start', justifyContent: 'center' },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.lg, color: colors.textPrimary },
  
  stepIndicatorContainer: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, backgroundColor: colors.surface },
  stepText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xs },
  stepBarRow: { flexDirection: 'row', gap: spacing.xxs },
  stepSegment: { flex: 1, height: spacing.xxs, backgroundColor: colors.border, borderRadius: borderRadius.xs },
  stepSegmentActive: { backgroundColor: colors.coral },
  
  listContent: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, paddingBottom: spacing.xxxxxl },
  sectionTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.lg, color: colors.textPrimary, marginTop: spacing.md, marginBottom: spacing.sm },
  
  serviceCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, padding: spacing.lg, borderRadius: borderRadius.md, marginBottom: spacing.md, borderWidth: spacing.unit, borderColor: colors.border },
  serviceCardSelected: { borderColor: colors.coral },
  serviceInfo: { flex: 1, paddingRight: spacing.sm },
  serviceName: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary, marginBottom: spacing.xxs },
  serviceDetail: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },
  serviceAction: { alignItems: 'flex-end', justifyContent: 'space-between', height: layout.headerHeight },
  servicePrice: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary, marginBottom: spacing.sm },
  selectBtn: { backgroundColor: colors.background, paddingVertical: spacing.xxs + spacing.xxxs, paddingHorizontal: spacing.sm, borderRadius: borderRadius.sm },
  selectBtnSelected: { backgroundColor: colors.coral },
  selectBtnText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textSecondary },
  selectBtnTextSelected: { color: colors.surface },
  
  footer: { position: 'absolute', bottom: spacing.none, left: spacing.none, right: spacing.none, backgroundColor: colors.surface, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderTopWidth: spacing.unit, borderTopColor: colors.border, paddingBottom: spacing.lg + spacing.xxs + spacing.xxxs, ...shadows.card },
  footerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  footerSummaryText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary, marginBottom: spacing.xxxs },
  footerTotalText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.primary },
  nextButton: { backgroundColor: colors.coral, height: layout.inputHeight, paddingHorizontal: spacing.xl, borderRadius: borderRadius.md, alignItems: 'center', justifyContent: 'center' },
  nextButtonDisabled: { backgroundColor: colors.border },
  nextButtonText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.surface },
  emptyContainer: { padding: spacing.xl, alignItems: 'center', justifyContent: 'center' },
  emptyText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textTertiary, textAlign: 'center' }
});
