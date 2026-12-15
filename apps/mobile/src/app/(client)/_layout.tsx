import { useRef } from 'react';
import { Tabs, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, fonts, fontSizes, layout, spacing } from '@/theme';
import { useLanguage } from '@/contexts/LanguageContext';
import { FavouritesProvider } from '../../contexts/FavouritesContext';
import { GroupGuardGate, useGroupRoleGuard } from '../../utils/useGroupRoleGuard';
import { tokenStorage } from '../../utils/token-storage';
import { PROFILE_LOGIN_ROUTE, profileTabPressDecision } from '../../utils/roleRouting';



// Figma confirmed: CLIENT has exactly 5 tabs
// Startseite | Suchen | Termine | Nachrichten | Profil

export default function ClientLayout() {
  const insets = useSafeAreaInsets();
  const { t } = useLanguage();
  const router = useRouter();
  const profileTabPressPendingRef = useRef(false);
  const isChecking = useGroupRoleGuard('client');

  return (
    <GroupGuardGate isChecking={isChecking} group="client">
      <FavouritesProvider>
        <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textTertiary,
          tabBarStyle: {
            backgroundColor: colors.background,
            borderTopColor: colors.border,
            borderTopWidth: spacing.unit,
            height: (layout.tabBarHeight - spacing.sm) + (insets.bottom > 0 ? insets.bottom : spacing.xs),
            paddingBottom: insets.bottom > 0 ? insets.bottom : spacing.xs,
            paddingTop: spacing.xs,
          },
          tabBarLabelStyle: {
            fontSize: fontSizes.xs,
            fontFamily: fonts.body,
          },
        }}
      >
        {/* ═══════════════════════════════════════
            5 TAB SCREENS — visible in bottom nav
            ═══════════════════════════════════════ */}
        <Tabs.Screen
          name="index"
          options={{
            title: t('tabHome'),
            tabBarIcon: ({ color, size }) => (
              <Feather name="home" size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="search"
          options={{
            title: t('tabSearch'),
            tabBarIcon: ({ color, size }) => (
              <Feather name="search" size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="appointments/index"
          options={{
            title: t('tabAppointments'),
            tabBarIcon: ({ color, size }) => (
              <Feather name="calendar" size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="chat/index"
          options={{
            title: t('tabMessages'),
            tabBarIcon: ({ color, size }) => (
              <Feather name="message-circle" size={size} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="profile/index"
          listeners={{
            tabPress: (e) => {
              // BUG-080: decide synchronously so the default tab switch is blocked
              // before any async token read; guests go straight to the login screen.
              e.preventDefault();
              if (profileTabPressPendingRef.current) return;
              profileTabPressPendingRef.current = true;
              void (async () => {
                try {
                  const token = await tokenStorage.getAccessToken();
                  if (profileTabPressDecision(Boolean(token)) === 'open-login') {
                    router.push(PROFILE_LOGIN_ROUTE as any);
                  } else {
                    router.navigate('/(client)/profile' as any);
                  }
                } finally {
                  profileTabPressPendingRef.current = false;
                }
              })();
            },
          }}
          options={{
            title: t('tabProfile'),
            tabBarIcon: ({ color, size }) => (
              <Feather name="user" size={size} color={color} />
            ),
          }}
        />

        {/* ═══════════════════════════════════════════════
            ALL NON-TAB SCREENS — href:null hides from bar
            Every file in (client)/ must appear here once.
            ═══════════════════════════════════════════════ */}
        <Tabs.Screen name="chat/[id]"                        options={{ href: null }} />
        <Tabs.Screen name="provider/[id]"                    options={{ href: null }} />
        <Tabs.Screen name="booking/services"                 options={{ href: null }} />
        <Tabs.Screen name="booking/staff"                    options={{ href: null }} />
        <Tabs.Screen name="booking/datetime"                 options={{ href: null }} />
        <Tabs.Screen name="booking/details"                  options={{ href: null }} />
        <Tabs.Screen name="booking/confirmation"             options={{ href: null }} />
        <Tabs.Screen name="appointments/[id]"                options={{ href: null }} />
        <Tabs.Screen name="appointments/reschedule/[id]"     options={{ href: null }} />
        <Tabs.Screen name="appointments/cancel/[id]"         options={{ href: null }} />
        <Tabs.Screen name="review/[bookingId]"               options={{ href: null }} />
        <Tabs.Screen name="favourites"                       options={{ href: null }} />
        <Tabs.Screen name="profile/edit"                     options={{ href: null }} />
        <Tabs.Screen name="profile/reviews"                  options={{ href: null }} />
      </Tabs>
    </FavouritesProvider>
    </GroupGuardGate>
  );
}
