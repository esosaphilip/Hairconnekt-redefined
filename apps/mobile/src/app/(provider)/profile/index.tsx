import React, { useState, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, SafeAreaView, TouchableOpacity, ScrollView, ActivityIndicator, Image, Alert, Switch } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { colors, fonts, fontSizes, spacing, shadows, borderRadius, layout } from '../../../theme';
import { tokenStorage } from '../../../utils/token-storage';
import { AuthService } from '../../../services/authService';
import { apiFetch, apiJson, ApiError } from '@/services/apiClient';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatReviewCount } from '@/utils/format';
import { mapHttpError } from '@/utils/error-messages';
import { debugError } from '@/utils/logger';
import { signOutDestination } from '../../../utils/roleRouting';
import { dismissAllThenReplace } from '../../../utils/useGroupRoleGuard';
import { useSetupStatus } from '../../../hooks/useSetupStatus';

type PickedImageAsset = {
  uri: string;
  mimeType?: string | null;
  fileName?: string | null;
};

const inferMimeType = (uri: string): string => {
  const normalized = uri.toLowerCase();
  if (normalized.endsWith('.png')) return 'image/png';
  if (normalized.endsWith('.webp')) return 'image/webp';
  if (normalized.endsWith('.heic') || normalized.endsWith('.heif')) return 'image/heic';
  return 'image/jpeg';
};

const inferFileName = (uri: string, fallback: string): string => {
  const candidate = uri.split('?')[0]?.split('/').pop();
  return candidate && candidate.includes('.') ? candidate : fallback;
};


export default function ProviderProfileHubScreen() {
  const router = useRouter();
  const { t, lang } = useLanguage();
  const { featureEnabled } = useSetupStatus();
  const [provider, setProvider] = useState<any>(null);
  const [user, setUser] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [autoAccept, setAutoAccept] = useState(false);
  const [isSavingAutoAccept, setIsSavingAutoAccept] = useState(false);
  // Only the first load shows the full-screen spinner; a focus reload keeps the current data.
  const loadedOnceRef = useRef(false);

  const loadData = useCallback(async () => {
    try {
      if (!loadedOnceRef.current) setIsLoading(true);
      const [pData, uData] = await Promise.all([
        apiJson<any>('/providers/me', { auth: true }).catch(() => null),
        apiJson<any>('/users/me', { auth: true }).catch(() => null),
      ]);

      if (pData) {
        const providerData = pData.data || pData;
        setProvider(providerData);
        setAutoAccept(providerData?.autoAcceptBookings === true);
      }
      if (uData) setUser(uData.data || uData);
    } catch (error) {
      debugError('Provider profile hub load failed', error);
    } finally {
      loadedOnceRef.current = true;
      setIsLoading(false);
    }
  }, []);

  // Reload on focus so returning from Edit / Availability shows fresh data.
  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData]),
  );

  const handlePickAvatar = async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(t('permissionMissingTitle'), t('photoPermissionBody'));
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });

    if (!result.canceled && result.assets && result.assets.length > 0) {
      uploadAvatar(result.assets[0]);
    }
  };

  const uploadAvatar = async (asset: PickedImageAsset) => {
    try {
      setIsUploading(true);
      const uri = asset.uri;
      
      const formData = new FormData();
      formData.append('avatar', {
        uri,
        name: asset.fileName || inferFileName(uri, 'avatar.jpg'),
        type: asset.mimeType || inferMimeType(uri),
      } as any);

      const res = await apiFetch('/providers/me/avatar', {
        auth: true,
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        const newUrl = data.data?.avatarUrl || uri;
        setProvider((prev: any) => ({ ...prev, avatarUrl: newUrl }));
        setUser((prev: any) => ({ ...prev, avatarUrl: newUrl }));
      } else {
        Alert.alert(t('error'), t('avatarUploadFailed'));
      }
    } catch (error) {
      debugError('Provider profile avatar upload failed', error);
    } finally {
      setIsUploading(false);
    }
  };

  // Optimistic toggle: flip immediately, PATCH /providers/me, revert + explain on failure.
  const handleToggleAutoAccept = async (next: boolean) => {
    const previous = autoAccept;
    setAutoAccept(next);
    setIsSavingAutoAccept(true);
    try {
      await apiJson('/providers/me', {
        auth: true,
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoAcceptBookings: next }),
      });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      setAutoAccept(previous);
      Alert.alert(t('error'), mapHttpError(status, undefined, lang));
    } finally {
      setIsSavingAutoAccept(false);
    }
  };

  const switchToClientMode = () => {
    Alert.alert(
      t('switchToClientTitle'),
      t('switchToClientBody'),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('next'),
          onPress: async () => {
            await AuthService.logout();
            router.replace('/(auth)/login?role=client' as any);
          },
        },
      ]
    );
  };

  const handleLogout = () => {
    Alert.alert(
      t('settingsLogoutConfirm'),
      t('settingsLogoutBody'),
      [
        { text: t('cancel'), style: 'cancel' },
        { 
          text: t('logout'), 
          style: 'destructive',
          onPress: async () => {
            await tokenStorage.clear();
            dismissAllThenReplace(router, signOutDestination());
          }
        }
      ]
    );
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </SafeAreaView>
    );
  }

  const fullName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
  const displayName = provider?.businessName || (fullName.length > 0 ? fullName : t('myProfile'));
  const avgRating = Number(provider?.avgRating);
  const totalReviews = Number(provider?.totalReviews);

  return (
    <SafeAreaView style={styles.safeContainer}>
      {/* HEADER */}
      <View style={styles.header}>
        <View style={{ width: fontSizes.xxl }} />
        <Text style={styles.headerTitle}>{t('tabProfile')}</Text>
        <TouchableOpacity
          onPress={() => router.push('/(shared)/settings' as any)}
          style={styles.headerIcon}
          accessibilityRole="button"
          accessibilityLabel={t('settingsTitle')}
        >
          <Feather name="settings" size={fontSizes.xxl} color={colors.primary} />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scrollContent} contentContainerStyle={styles.scrollInner}>
        
        {/* TOP SECTION */}
        <View style={styles.topSection}>
          <TouchableOpacity style={styles.avatarContainer} onPress={handlePickAvatar} disabled={isUploading}>
            {user?.avatarUrl ? (
              <Image source={{ uri: user.avatarUrl }} style={styles.avatar} />
            ) : (
              <View style={styles.avatarPlaceholder}>
                <Feather name="user" size={spacing.xxl} color={colors.textSecondary} />
              </View>
            )}
            <View style={styles.cameraIconBadge}>
              {isUploading ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Feather name="camera" size={fontSizes.md} color={colors.primary} />
              )}
            </View>
          </TouchableOpacity>

          <Text style={styles.displayName}>{displayName}</Text>
          
          <View style={styles.locationRow}>
            <Feather name="map-pin" size={fontSizes.sm} color={colors.textSecondary} />
            <Text style={styles.locationText}>{provider?.city || t('notSpecified')}</Text>
          </View>

          {Number.isFinite(avgRating) && avgRating > 0 && (
            <Text style={styles.ratingText}>
              ⭐ {avgRating.toFixed(1)} ({formatReviewCount(Number.isFinite(totalReviews) ? totalReviews : 0, lang)})
            </Text>
          )}

          <View style={[styles.statusBadge, provider?.status?.toLowerCase() === 'approved' ? styles.statusApproved : styles.statusPending]}>
            <Text style={[styles.statusBadgeText, provider?.status?.toLowerCase() === 'approved' ? styles.statusApprovedText : styles.statusPendingText]}>
              {provider?.status?.toLowerCase() === 'approved' ? t('providerVerified') : t('providerUnderReview')}
            </Text>
          </View>
        </View>

        {/* MENU CARDS */}
        <View style={styles.menuContainer}>
          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/profile/edit')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('providerEditTitle')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>

          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/profile/preview')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('providerProfilePreview')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>

          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/services')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('providerServicesPrices')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>

          {featureEnabled && (
            <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/team')}>
              <View style={[styles.menuCardLeft, { gap: spacing.sm }]}>
                <Text style={styles.menuCardText}>{t('teamMenuTitle')}</Text>
                <View style={styles.newBadge}>
                  <Text style={styles.newBadgeText}>{t('teamMenuBadgeNew')}</Text>
                </View>
              </View>
              <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
            </TouchableOpacity>
          )}

          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/portfolio')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('providerPortfolio')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>

          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/availability')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('availabilityTitle')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>
          
          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(provider)/reviews')}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('providerReviewsTitle')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>
          
          <TouchableOpacity style={styles.menuCard} onPress={() => router.push('/(shared)/settings' as any)}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.menuCardText}>{t('settingsTitle')}</Text>
            </View>
            <Feather name="chevron-right" size={fontSizes.xl} color={colors.textTertiary} />
          </TouchableOpacity>

          <View style={[styles.menuCard, styles.autoAcceptCard]}>
            <View style={[styles.menuCardLeft, styles.autoAcceptLeft]}>
              <Text style={styles.menuCardText}>{t('providerAutoAcceptTitle')}</Text>
              <Text style={styles.autoAcceptHint}>{t('providerAutoAcceptHint')}</Text>
            </View>
            <Switch
              value={autoAccept}
              onValueChange={handleToggleAutoAccept}
              disabled={isSavingAutoAccept}
              accessibilityRole="switch"
              accessibilityLabel={t('providerAutoAcceptTitle')}
              accessibilityState={{ checked: autoAccept, disabled: isSavingAutoAccept }}
              trackColor={{ false: colors.borderStrong, true: colors.green }}
              thumbColor={colors.background}
              ios_backgroundColor={colors.borderStrong}
            />
          </View>
        </View>

        {/* SWITCH COMPONENT */}
        <View style={styles.menuContainer}>
          <TouchableOpacity style={[styles.menuCard, styles.switchModeCard]} onPress={switchToClientMode}>
            <View style={styles.menuCardLeft}>
              <Text style={styles.switchModeText}>{t('providerSwitchToClient')}</Text>
            </View>
          </TouchableOpacity>
        </View>

        {/* LOGOUT */}
        <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
          <Text style={styles.logoutText}>{t('logout').toUpperCase()}</Text>
        </TouchableOpacity>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.surfaceCard },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background },
  
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.background,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  headerIcon: { padding: spacing.xs },

  scrollContent: { flex: 1 },
  scrollInner: { paddingBottom: spacing.xl2 },

  topSection: {
    alignItems: 'center',
    paddingVertical: spacing.xl,
    backgroundColor: colors.background,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
    marginBottom: spacing.lg,
  },
  avatarContainer: {
    width: layout.avatarLg,
    height: layout.avatarLg,
    borderRadius: layout.avatarMd - spacing.xs,
    borderWidth: spacing.xxxs,
    borderColor: colors.gold,
    marginBottom: spacing.md,
    position: 'relative',
  },
  avatar: { width: '100%', height: '100%', borderRadius: layout.avatarMd - spacing.sm - spacing.xxxs },
  avatarPlaceholder: { width: '100%', height: '100%', borderRadius: layout.avatarMd - spacing.sm - spacing.xxxs, backgroundColor: colors.surface, justifyContent: 'center', alignItems: 'center' },
  cameraIconBadge: {
    position: 'absolute',
    bottom: -spacing.xxs,
    right: -spacing.xxs,
    width: spacing.xl,
    height: spacing.xl,
    borderRadius: borderRadius.md,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    ...shadows.card,
    borderWidth: spacing.unit,
    borderColor: colors.border,
  },
  displayName: { fontFamily: fonts.heading, fontSize: fontSizes.xxl, color: colors.primary, marginBottom: spacing.xs, textAlign: 'center' },
  locationRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xs },
  locationText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textMuted, marginLeft: spacing.xxs },
  ratingText: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textMuted, marginBottom: spacing.sm },
  
  statusBadge: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs + spacing.xxxs, borderRadius: borderRadius.md, marginTop: spacing.xs },
  statusApproved: { backgroundColor: colors.tealLight },
  statusPending: { backgroundColor: colors.orangeLight },
  statusBadgeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xs },
  statusApprovedText: { color: colors.teal },
  statusPendingText: { color: colors.orange },

  menuContainer: { paddingHorizontal: spacing.lg },
  menuCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.sm,
    ...shadows.card,
  },
  menuCardLeft: { flexDirection: 'row', alignItems: 'center' },
  menuCardText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.textPrimary },
  autoAcceptCard: { height: 'auto', paddingVertical: spacing.md },
  autoAcceptLeft: { flex: 1, flexDirection: 'column', alignItems: 'flex-start', marginRight: spacing.md },
  autoAcceptHint: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textMuted, marginTop: spacing.xxxs },
  newBadge: {
    backgroundColor: colors.coral,
    borderRadius: borderRadius.sm,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.unit,
  },
  newBadgeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.xs, color: colors.background },
  switchModeCard: { borderWidth: spacing.unit, borderColor: colors.teal, marginTop: spacing.lg },
  switchModeText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.teal },

  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.xl,
    paddingVertical: spacing.md,
  },
  logoutText: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.error },
});
