// apps/mobile/src/hooks/useHardwareBack.ts
// Routes the Android hardware/gesture back button to the same target as the
// screen's in-app back arrow. The booking, team and services screens are hidden
// tabs, so `router.back()` lands on Home; each screen keeps its explicit back
// handler and this hook only wires the hardware button to it. No effect on iOS.
import { useCallback, useRef } from 'react';
import { BackHandler, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';

export function useHardwareBack(handler: () => void): void {
  // Latest-ref so the subscription stays stable per focus while always calling
  // the current handler.
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') {
        return undefined;
      }
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        handlerRef.current();
        return true;
      });
      return () => subscription.remove();
    }, []),
  );
}
