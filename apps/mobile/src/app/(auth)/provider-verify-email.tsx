import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  ScrollView,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as Sentry from '@sentry/react-native';
import { colors, fonts, fontSizes, spacing, borderRadius, layout } from '../../theme';
import { GermanErrorBanner } from '../../components/GermanErrorBanner';
import { mapHttpError } from '../../utils/error-messages';
import { tokenStorage } from '../../utils/token-storage';
import { useLanguage } from '@/contexts/LanguageContext';
import { ApiError, apiJson } from '@/services/apiClient';
import {
  formatCooldownClock,
  initialVerifyBanner,
  resolveVerifyResendError,
  RESEND_COOLDOWN_SECONDS,
  type VerifyEmailBanner,
} from '../../utils/verifyEmail';
import type { User } from '@/types/user';

type CurrentUserResponse = Pick<
  User,
  'id' | 'email' | 'role' | 'firstName' | 'lastName'
>;

type ProviderProfileResponse = {
  status?: string | null;
};

const normalizeProviderStatus = (status?: string | null): string =>
  status?.trim().toLowerCase() ?? '';

export default function VerifyEmailScreen() {
  const router = useRouter();
  const { email, deliveryFailed, codeSent } = useLocalSearchParams<{
    email?: string;
    deliveryFailed?: string;
    codeSent?: string;
  }>();
  const { lang, t } = useLanguage();
  const emailString = typeof email === 'string' ? email : '';

  const isCodeJustSent = codeSent === '1' && deliveryFailed !== '1';

  const [otp, setOtp] = useState<string[]>(Array(6).fill(''));
  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(isCodeJustSent ? RESEND_COOLDOWN_SECONDS : 0);
  // A1: exactly one banner at a time. `banner` replaces the old
  // red-error + yellow-delivery pair, which could show simultaneously.
  const [banner, setBanner] = useState<VerifyEmailBanner>(
    initialVerifyBanner(deliveryFailed === '1'),
  );
  const [errorMessage, setErrorMessage] = useState('');
  const [errorStatus, setErrorStatus] = useState<number | undefined>();

  const showError = (message: string, status?: number) => {
    setErrorMessage(message);
    setErrorStatus(status);
    setBanner('error');
  };

  const otpRefs = useRef<Array<TextInput | null>>([]);

  const isCounting = resendCountdown > 0;
  useEffect(() => {
    if (!isCounting) return;
    const timer = setInterval(() => {
      setResendCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [isCounting]);

  useEffect(() => {
    setTimeout(() => otpRefs.current[0]?.focus(), 150);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await tokenStorage.getAccessToken();
      if (cancelled) return;
      // Allow fresh registration to stay without bearer token if email param present
      if (!token && !emailString) {
        router.replace('/(auth)/login?role=provider' as any);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [emailString, router]);

  const handleOtpChange = (text: string, index: number) => {
    const cleaned = text.replace(/\D/g, '');

    if (cleaned.length === 6 && /^\d{6}$/.test(cleaned)) {
      const digits = cleaned.split('');
      setOtp(digits);
      otpRefs.current[5]?.focus();
      return;
    }

    const newOtp = [...otp];
    newOtp[index] = cleaned.slice(-1);
    setOtp(newOtp);

    if (cleaned && index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyPress = (e: any, index: number) => {
    if (e.nativeEvent.key === 'Backspace' && !otp[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
      const newOtp = [...otp];
      newOtp[index - 1] = '';
      setOtp(newOtp);
    }
  };

  const handleVerify = async () => {
    Keyboard.dismiss();
    const code = otp.join('');
    if (code.length < 6) {
      showError(t('otpEnter6Digits'), 400);
      return;
    }

    try {
      setIsLoading(true);
      // Clear only the red banner; a param-driven yellow delivery banner stays.
      setBanner((prev) => (prev === 'error' ? 'none' : prev));
      setErrorStatus(undefined);

      const verifyResponse = await apiJson<{
        accessToken: string;
        refreshToken: string;
        user: { id: string; email: string; firstName: string; lastName?: string; role: string };
      } & { success: true; alreadyVerified?: boolean }>('/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailString, code }),
      });

      if (verifyResponse.accessToken && verifyResponse.refreshToken) {
        await tokenStorage.save(
          verifyResponse.accessToken,
          verifyResponse.refreshToken,
          'provider',
        );
      }
      if (verifyResponse.user) {
        await tokenStorage.setUser(verifyResponse.user);
      }

      try {
        const provider = await apiJson<ProviderProfileResponse>('/providers/me', { auth: true });
        if (normalizeProviderStatus(provider.status) === 'approved') {
          router.replace('/(provider)' as any);
        } else {
          router.replace('/(provider)/pending' as any);
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          router.replace('/(auth)/provider-register/type' as any);
        } else if (error instanceof ApiError && error.status === 401) {
          router.replace('/(auth)/login?role=provider' as any);
        } else {
          if (error instanceof Error) Sentry.captureException(error);
          router.replace('/(provider)/pending' as any);
        }
      }
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      setErrorStatus(status);

      if (status === 400) {
        setErrorMessage(t('verifyEmailInvalidCode'));
      } else if (status === 410) {
        setErrorMessage(t('verifyEmailExpiredCode'));
      } else if (status === 429) {
        setErrorMessage(t('verifyEmailTooManyRequests'));
      } else {
        if (error instanceof Error) Sentry.captureException(error);
        setErrorMessage(mapHttpError(status, error instanceof Error ? error.message : undefined, lang));
      }
      setBanner('error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleResend = async () => {
    Keyboard.dismiss();
    if (resendCountdown > 0) return;
    try {
      setIsResending(true);
      setBanner((prev) => (prev === 'error' ? 'none' : prev));
      setErrorStatus(undefined);
      setOtp(Array(6).fill(''));
      otpRefs.current[0]?.focus();

      await apiJson<unknown>('/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailString }),
      });
      // A code really went out — clear any banner and start the cooldown.
      setBanner('none');
      setResendCountdown(RESEND_COOLDOWN_SECONDS);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      const body = error instanceof ApiError ? error.body : undefined;
      const outcome = resolveVerifyResendError(status, body);

      if (outcome.countdownSeconds > 0) {
        setResendCountdown(outcome.countdownSeconds);
      }
      if (outcome.banner === 'error') {
        if (outcome.errorMessageKey) {
          setErrorMessage(t(outcome.errorMessageKey));
        } else {
          if (error instanceof Error) Sentry.captureException(error);
          setErrorMessage(mapHttpError(status, error instanceof Error ? error.message : undefined, lang));
        }
        setErrorStatus(outcome.errorStatus);
      }
      // A3/A2: delivery-failed → yellow banner, cooldown → no banner.
      setBanner(outcome.banner);
    } finally {
      setIsResending(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeContainer}>
      <KeyboardAvoidingView
        style={styles.keyboardContainer}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.header}>
            <Feather name="mail" size={layout.inputHeight} color={colors.coral} />
            <Text style={styles.title}>{t('verifyEmailTitle')}</Text>
            <Text style={styles.subtitle}>
              {t('verifyEmailBody').replace('{email}', emailString || t('yourEmailAddress'))}
            </Text>
          </View>

          <GermanErrorBanner
            visible={banner === 'error'}
            message={errorMessage}
            statusCode={errorStatus}
            onDismiss={() => setBanner('none')}
          />

          {banner === 'delivery' && (
            <View style={styles.deliveryWarning}>
              <Text style={styles.deliveryWarningText}>{t('verifyEmailDeliveryFailed')}</Text>
            </View>
          )}

          <View style={styles.otpContainer}>
            {otp.map((digit, index) => (
              <TextInput
                key={index}
                ref={(ref) => {
                  otpRefs.current[index] = ref;
                }}
                style={[styles.otpInput, digit ? styles.otpInputFilled : null]}
                value={digit}
                onChangeText={(text) => handleOtpChange(text, index)}
                onKeyPress={(e) => handleOtpKeyPress(e, index)}
                keyboardType="number-pad"
                maxLength={6}
                selectTextOnFocus
              />
            ))}
          </View>

          <TouchableOpacity
            style={[
              styles.verifyButton,
              otp.join('').length < 6 && styles.verifyButtonDisabled,
            ]}
            onPress={handleVerify}
            disabled={isLoading || otp.join('').length < 6}
          >
            {isLoading ? (
              <ActivityIndicator color={colors.background} />
            ) : (
              <Text style={styles.verifyButtonText}>{t('confirm')}</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.resendButton}
            onPress={handleResend}
            disabled={resendCountdown > 0 || isResending}
          >
            <Text
              style={[
                styles.resendText,
                resendCountdown > 0 && styles.resendTextDisabled,
              ]}
            >
              {resendCountdown > 0
                ? t('verifyEmailResendCooldown').replace('{time}', formatCooldownClock(resendCountdown))
                : t('verifyEmailResend')}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeContainer: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.lg,
  },
  keyboardContainer: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  deliveryWarning: {
    marginTop: spacing.md,
    marginBottom: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: 'rgba(255, 193, 7, 0.12)',
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: 'rgba(255, 152, 0, 0.35)',
  },
  deliveryWarningText: {
    fontFamily: fonts.bodyMedium,
    fontSize: fontSizes.sm,
    color: '#7a5500',
    textAlign: 'center',
  },
  header: {
    alignItems: 'center',
    paddingTop: spacing.xxl,
    paddingBottom: spacing.xl,
  },
  title: {
    fontFamily: fonts.heading,
    fontSize: fontSizes.xxxl,
    color: colors.primary,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    textAlign: 'center',
  },
  subtitle: {
    fontFamily: fonts.body,
    fontSize: fontSizes.md,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: spacing.lg,
  },
  emailText: {
    fontFamily: fonts.bodyBold,
    color: colors.textPrimary,
  },
  otpContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: spacing.xl,
  },
  otpInput: {
    width: layout.inputHeight,
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    borderWidth: spacing.unit,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    textAlign: 'center',
    fontSize: fontSizes.xl,
    fontFamily: fonts.bodyBold,
    color: colors.textPrimary,
  },
  otpInputFilled: {
    borderColor: colors.coral,
    backgroundColor: colors.background,
  },
  verifyButton: {
    backgroundColor: colors.coral,
    height: layout.buttonHeight,
    borderRadius: borderRadius.md,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  verifyButtonDisabled: {
    backgroundColor: colors.border,
  },
  verifyButtonText: {
    fontFamily: fonts.bodyBold,
    fontSize: fontSizes.md,
    color: colors.background,
  },
  resendButton: {
    alignItems: 'center',
    padding: spacing.md,
  },
  resendText: {
    fontFamily: fonts.bodyMedium,
    fontSize: fontSizes.sm,
    color: colors.teal,
    textDecorationLine: 'underline',
  },
  resendTextDisabled: {
    color: colors.textTertiary,
    textDecorationLine: 'none',
  },
});
