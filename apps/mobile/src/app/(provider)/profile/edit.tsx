import React, { useRef, useState, useEffect } from 'react';
import { View, Text, StyleSheet, SafeAreaView, TouchableOpacity, ScrollView, TextInput, Image, ActivityIndicator, Platform, KeyboardAvoidingView, Keyboard } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import Slider from '@react-native-community/slider';
import { colors, fonts, fontSizes, spacing, shadows, borderRadius, layout } from '../../../theme';
import { PrimaryButton } from '../../../components/PrimaryButton';
import { FormInput } from '../../../components/FormInput';
import { GermanErrorBanner } from '../../../components/GermanErrorBanner';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch, apiJson } from '@/services/apiClient';
import { debugError } from '@/utils/logger';
import { useHardwareBack } from '@/hooks/useHardwareBack';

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

const LANGUAGE_CODE_MAP = {
  de: 'de',
  en: 'en',
  fr: 'fr',
  ar: 'ar',
  tr: 'tr',
  ha: 'ha',
  yo: 'yo',
  ig: 'ig',
  Deutsch: 'de',
  Englisch: 'en',
  Französisch: 'fr',
  Arabisch: 'ar',
  Türkisch: 'tr',
  Hausa: 'ha',
  Yoruba: 'yo',
  Igbo: 'ig',
} as const;

const normalizeLanguageValue = (value: string): string =>
  LANGUAGE_CODE_MAP[value as keyof typeof LANGUAGE_CODE_MAP] ?? value;

const normalizeLanguages = (values: string[] | undefined): string[] => {
  const normalized = (values ?? []).map(normalizeLanguageValue);
  return Array.from(new Set(normalized));
};

const AVAILABLE_LANGUAGES = [
  { value: 'de', labelKey: 'languageGerman' },
  { value: 'en', labelKey: 'languageEnglish' },
  { value: 'fr', labelKey: 'languageFrench' },
  { value: 'ar', labelKey: 'languageArabic' },
  { value: 'tr', labelKey: 'languageTurkish' },
  { value: 'ha', labelKey: 'languageHausa' },
  { value: 'yo', labelKey: 'languageYoruba' },
  { value: 'ig', labelKey: 'languageIgbo' },
];

type CancellationPolicy = '24h' | '48h' | '72h';

export default function EditProfileScreen() {
  const router = useRouter();
  const { t } = useLanguage();

  // Android hardware back must land where the in-app back arrow goes (HAI-56).
  const goBackToProfile = () => {
    router.replace('/(provider)/profile');
  };
  useHardwareBack(goBackToProfile);

  const businessNameRef = useRef<TextInput>(null);
  const bioRef = useRef<TextInput>(null);
  const streetRef = useRef<TextInput>(null);
  const houseNumberRef = useRef<TextInput>(null);
  const postalCodeRef = useRef<TextInput>(null);
  const cityRef = useRef<TextInput>(null);

  const [form, setForm] = useState({
    businessName: '',
    bio: '',
    street: '',
    houseNumber: '',
    postalCode: '',
    city: '',
    cancellationPolicy: '24h' as CancellationPolicy,
    languages: [] as string[],
    serviceRadius: 15,
  });

  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  // BUG 4: bump after upload to force Image re-render
  const [avatarVersion, setAvatarVersion] = useState(Date.now());
  const [errorMessage, setErrorMessage] = useState('');
  const [errorVisible, setErrorVisible] = useState(false);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);
  const [errorAction, setErrorAction] = useState<'load' | 'save' | 'avatar'>('load');
  const [lastAvatarUploadUri, setLastAvatarUploadUri] = useState<PickedImageAsset | null>(null);

  useEffect(() => {
    loadProfile();
  }, []);

  const loadProfile = async () => {
    try {
      setIsLoading(true);
      setErrorVisible(false);
      setErrorStatus(undefined);
      const data = await apiJson<any>('/providers/me', { auth: true, timeoutMs: 20000, retryCount: 1 });
      setForm({
        businessName: data.businessName || '',
        bio: data.bio || '',
        street: data.street || '',
        houseNumber: data.houseNumber || '',
        postalCode: data.postalCode || '',
        city: data.city || '',
        cancellationPolicy: (data.cancellationPolicy as CancellationPolicy) || '24h',
        languages: normalizeLanguages(data.languages),
        serviceRadius: data.serviceRadius || 15,
      });
      if (data.avatarUrl) {
        setAvatarUri(data.avatarUrl);
      }
    } catch (error: any) {
      setErrorAction('load');
      setErrorStatus(error?.status ?? error?.response?.status);
      setErrorMessage(error?.message ?? t('errorUnknown'));
      setErrorVisible(true);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    Keyboard.dismiss();
    try {
      setIsSaving(true);
      setErrorVisible(false);
      await apiJson<any>('/providers/me', {
        method: 'PATCH',
        auth: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
        timeoutMs: 20000,
      });

      router.replace('/(provider)/profile');
    } catch (error: any) {
      setErrorAction('save');
      setErrorStatus(error?.status ?? error?.response?.status);
      setErrorMessage(error?.message ?? t('errorUnknown'));
      setErrorVisible(true);
    } finally {
      setIsSaving(false);
    }
  };

  const pickAvatar = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: 'images',
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
        exif: false,
      });

      if (!result.canceled && result.assets[0]) {
        uploadAvatar(result.assets[0]);
      }
    } catch (error) {
      debugError('Provider avatar selection failed', error);
      setErrorMessage(t('providerEditPickImageError'));
      setErrorVisible(true);
    }
  };

  const uploadAvatar = async (asset: PickedImageAsset) => {
    try {
      setIsUploadingAvatar(true);
      setErrorVisible(false);
      setLastAvatarUploadUri(asset);
      
      // Optimistically show it
      setAvatarUri(asset.uri);

      const formData = new FormData();
      const uri = asset.uri;
      
      formData.append('avatar', {
        uri,
        type: asset.mimeType || inferMimeType(uri),
        name: asset.fileName || inferFileName(uri, 'avatar.jpg'),
      } as any);

      const response = await apiFetch('/providers/me/avatar', {
        method: 'POST',
        auth: true,
        body: formData,
        timeoutMs: 60000,
      });

      if (!response.ok) {
        throw { status: response.status };
      }
      // BUG 4: bust cache so Image re-renders with new photo
      setAvatarVersion(Date.now());
    } catch (error: any) {
      setErrorAction('avatar');
      setErrorStatus(error?.status ?? error?.response?.status);
      setErrorMessage(error?.message ?? t('errorUnknown'));
      setErrorVisible(true);
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const toggleLanguage = (lang: string) => {
    setForm(prev => {
      if (prev.languages.includes(lang)) {
        return { ...prev, languages: prev.languages.filter(l => l !== lang) };
      } else {
        return { ...prev, languages: [...prev.languages, lang] };
      }
    });
  };

  const handleRetry = async () => {
    if (errorAction === 'save') {
      await handleSave();
      return;
    }
    if (errorAction === 'avatar') {
      if (lastAvatarUploadUri) {
        await uploadAvatar(lastAvatarUploadUri);
      }
      return;
    }
    await loadProfile();
  };

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={colors.coral} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeContainer}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={goBackToProfile}
          style={styles.headerButton}
          accessibilityRole="button"
          accessibilityLabel={t('back')}
        >
          <Feather name="arrow-left" size={24} color={colors.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('providerEditTitle')}</Text>
        <TouchableOpacity onPress={handleSave} style={styles.headerButton}>
          <Text style={styles.headerSaveText}>{t('save')}</Text>
        </TouchableOpacity>
      </View>

      <GermanErrorBanner
        visible={errorVisible}
        statusCode={errorStatus}
        message={errorMessage}
        actionLabel={t('appointmentsRetry')}
        onAction={handleRetry}
      />

      <KeyboardAvoidingView
        style={styles.keyboardContainer}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
      >
        <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          <View style={styles.avatarSection}>
            <TouchableOpacity
              style={styles.avatarContainer}
              onPress={pickAvatar}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={t('avatarPick')}
            >
              {avatarUri ? (
                <Image key={`avatar-${avatarVersion}`} source={{ uri: avatarUri }} style={styles.avatarImage} />
              ) : (
                <View style={styles.avatarPlaceholder}>
                  <Feather name="user" size={48} color={colors.primaryLight} />
                </View>
              )}
              
              {isUploadingAvatar && (
                <View style={styles.avatarLoadingOverlay}>
                  <ActivityIndicator size="small" color={colors.background} />
                </View>
              )}

              <View style={styles.cameraIconContainer}>
                <Feather name="camera" size={16} color={colors.primary} />
              </View>
            </TouchableOpacity>
          </View>

          <FormInput
            ref={businessNameRef}
            label={t('providerEditName')}
            value={form.businessName}
            onChangeText={(val) => setForm({ ...form, businessName: val })}
            placeholder={t('providerEditDisplayNamePlaceholder')}
            maxLength={100}
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => bioRef.current?.focus()}
          />

          <View style={styles.inputGroup}>
            <Text style={styles.label}>{t('providerEditBio')}</Text>
            <TextInput
              ref={bioRef}
              style={styles.bioInput}
              value={form.bio}
              onChangeText={(val) => setForm({ ...form, bio: val })}
              placeholder={t('providerEditBioPlaceholder')}
              placeholderTextColor={colors.textTertiary}
              multiline
              maxLength={500}
              textAlignVertical="top"
              returnKeyType="done"
              blurOnSubmit={true}
              onSubmitEditing={() => streetRef.current?.focus()}
            />
            <Text style={styles.charCount}>{form.bio.length}/500</Text>
          </View>

          <View style={styles.rowInputs}>
            <View style={{ flex: 2, marginRight: spacing.md }}>
              <FormInput
                ref={streetRef}
                label={t('providerEditStreet')}
                value={form.street}
                onChangeText={(val) => setForm({ ...form, street: val })}
                placeholder={t('providerEditStreet')}
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => houseNumberRef.current?.focus()}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FormInput
                ref={houseNumberRef}
                label={t('providerEditHouseNumber')}
                value={form.houseNumber}
                onChangeText={(val) => setForm({ ...form, houseNumber: val })}
                placeholder="12a"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => postalCodeRef.current?.focus()}
              />
            </View>
          </View>

          <View style={styles.rowInputs}>
            <View style={{ flex: 1, marginRight: spacing.md }}>
              <FormInput
                ref={postalCodeRef}
                label={t('providerEditPostalCode')}
                value={form.postalCode}
                onChangeText={(val) => setForm({ ...form, postalCode: val })}
                placeholder="10115"
                keyboardType="number-pad"
                inputMode="numeric"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => cityRef.current?.focus()}
              />
            </View>
            <View style={{ flex: 2 }}>
              <FormInput
                ref={cityRef}
                label={t('providerEditCity')}
                value={form.city}
                onChangeText={(val) => setForm({ ...form, city: val })}
                placeholder="Berlin"
                returnKeyType="done"
                onSubmitEditing={handleSave}
              />
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>
              {t('providerEditRadius')}: {form.serviceRadius} km
            </Text>
            <Slider
              style={styles.slider}
              minimumValue={5}
              maximumValue={50}
              step={5}
              value={form.serviceRadius}
              onValueChange={(val) => setForm({ ...form, serviceRadius: val })}
              minimumTrackTintColor={colors.coral}
              maximumTrackTintColor={colors.borderStrong}
              thumbTintColor={colors.coral}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.sectionTitle}>{t('providerEditLanguages')}</Text>
            <View style={styles.chipContainer}>
              {AVAILABLE_LANGUAGES.map((item) => {
                const isSelected = form.languages.includes(item.value);
                return (
                  <TouchableOpacity
                    key={item.value}
                    style={[styles.chip, isSelected && styles.chipSelected]}
                    onPress={() => toggleLanguage(item.value)}
                  >
                    <Text style={[styles.chipText, isSelected && styles.chipTextSelected]}>{t(item.labelKey)}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.sectionTitle}>{t('providerEditCancellation')}</Text>

            <TouchableOpacity
              style={[styles.radioCard, form.cancellationPolicy === '24h' && styles.radioCardSelected]}
              onPress={() => setForm({ ...form, cancellationPolicy: '24h' })}
              activeOpacity={0.8}
            >
              <View style={styles.radioHeader}>
                <Text style={[styles.radioTitle, form.cancellationPolicy === '24h' && styles.radioTitleSelected]}>
                  {t('providerEditCancel24')}
                </Text>
                <View style={[styles.radioCircle, form.cancellationPolicy === '24h' && styles.radioCircleSelected]}>
                  {form.cancellationPolicy === '24h' && <View style={styles.radioInnerCircle} />}
                </View>
              </View>
              <Text style={styles.radioDesc}>{t('providerEditCancel24Desc')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.radioCard, form.cancellationPolicy === '48h' && styles.radioCardSelected]}
              onPress={() => setForm({ ...form, cancellationPolicy: '48h' })}
              activeOpacity={0.8}
            >
              <View style={styles.radioHeader}>
                <Text style={[styles.radioTitle, form.cancellationPolicy === '48h' && styles.radioTitleSelected]}>
                  {t('providerEditCancel48')}
                </Text>
                <View style={[styles.radioCircle, form.cancellationPolicy === '48h' && styles.radioCircleSelected]}>
                  {form.cancellationPolicy === '48h' && <View style={styles.radioInnerCircle} />}
                </View>
              </View>
              <Text style={styles.radioDesc}>{t('providerEditCancel48Desc')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.radioCard, form.cancellationPolicy === '72h' && styles.radioCardSelected]}
              onPress={() => setForm({ ...form, cancellationPolicy: '72h' })}
              activeOpacity={0.8}
            >
              <View style={styles.radioHeader}>
                <Text style={[styles.radioTitle, form.cancellationPolicy === '72h' && styles.radioTitleSelected]}>
                  {t('providerEditCancel72')}
                </Text>
                <View style={[styles.radioCircle, form.cancellationPolicy === '72h' && styles.radioCircleSelected]}>
                  {form.cancellationPolicy === '72h' && <View style={styles.radioInnerCircle} />}
                </View>
              </View>
              <Text style={styles.radioDesc}>{t('providerEditCancel72Desc')}</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>

        <View style={styles.footer}>
          <PrimaryButton label={t('providerEditSave')} onPress={handleSave} loading={isSaving} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: { flex: 1, backgroundColor: colors.background },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background },
  keyboardContainer: { flex: 1 },
  
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: spacing.unit,
    borderBottomColor: colors.border,
  },
  headerButton: { minWidth: layout.headerHeight, height: layout.iconButton, justifyContent: 'center' },
  headerTitle: { fontFamily: fonts.heading, fontSize: fontSizes.xl, color: colors.primary },
  headerSaveText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.md, color: colors.teal, textAlign: 'right' },

  scrollContainer: { padding: spacing.lg, paddingBottom: spacing.xl2 },

  avatarSection: { alignItems: 'center', marginBottom: spacing.xl },
  avatarContainer: {
    width: layout.avatarXl,
    height: layout.avatarXl,
    borderRadius: layout.buttonHeight + borderRadius.xs,
    borderWidth: spacing.xxxs,
    borderColor: colors.gold,
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  avatarImage: { width: '100%', height: '100%', borderRadius: layout.buttonHeight + borderRadius.xs },
  avatarPlaceholder: { width: '100%', height: '100%', borderRadius: layout.buttonHeight + borderRadius.xs, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.surface },
  avatarLoadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.4)',
    borderRadius: layout.buttonHeight + borderRadius.xs,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cameraIconContainer: {
    position: 'absolute',
    bottom: spacing.none,
    right: spacing.none,
    width: layout.buttonHeightSm,
    height: layout.buttonHeightSm,
    borderRadius: borderRadius.lg - borderRadius.xs,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    ...shadows.card,
  },

  inputGroup: { marginBottom: spacing.xl },
  label: { fontFamily: fonts.bodyBold, fontSize: fontSizes.sm, color: colors.textPrimary, marginBottom: spacing.sm },
  sectionTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary, marginBottom: spacing.md },
  
  bioInput: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.sm + borderRadius.xs + spacing.xxxs,
    padding: spacing.md,
    minHeight: layout.textAreaHeight,
    fontFamily: fonts.body,
    fontSize: fontSizes.md,
    color: colors.textPrimary,
  },
  charCount: { fontFamily: fonts.body, fontSize: fontSizes.xs, color: colors.textTertiary, textAlign: 'right', marginTop: spacing.xxs },

  slider: { width: '100%', height: layout.iconButton },

  chipContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.s,
    borderRadius: borderRadius.pill,
    backgroundColor: colors.surface,
    borderWidth: spacing.unit,
    borderColor: 'transparent',
  },
  chipSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontFamily: fonts.bodyMedium, fontSize: fontSizes.sm, color: colors.textPrimary },
  chipTextSelected: { color: colors.background },

  radioCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.md,
    padding: spacing.lg,
    marginBottom: spacing.md,
    borderWidth: spacing.xxxs,
    borderColor: colors.border,
    ...shadows.card,
  },
  radioCardSelected: { borderColor: colors.coral, backgroundColor: colors.coralTintSoft },
  radioHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xs },
  radioTitle: { fontFamily: fonts.bodyBold, fontSize: fontSizes.md, color: colors.textPrimary },
  radioTitleSelected: { color: colors.coral },
  radioCircle: {
    width: spacing.lg,
    height: spacing.lg,
    borderRadius: borderRadius.sm,
    borderWidth: spacing.xxxs,
    borderColor: colors.borderStrong,
    justifyContent: 'center',
    alignItems: 'center',
  },
  radioCircleSelected: { borderColor: colors.coral },
  radioInnerCircle: { width: fontSizes.xs, height: fontSizes.xs, borderRadius: borderRadius.xs + spacing.xxs, backgroundColor: colors.coral },
  radioDesc: { fontFamily: fonts.body, fontSize: fontSizes.sm, color: colors.textSecondary },

  footer: {
    padding: spacing.lg,
    paddingBottom: Platform.OS === 'ios' ? spacing.xl : spacing.lg,
    backgroundColor: colors.background,
    borderTopWidth: spacing.unit,
    borderTopColor: colors.border,
  },
  rowInputs: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: spacing.sm }
});
