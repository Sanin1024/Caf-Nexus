import React from 'react';
import { router } from 'expo-router';
import { Text, View } from 'react-native';

import { useAuth } from '@/contexts/AuthContext';
import {
  AppScreen,
  BrandHeader,
  Heading,
  Colors
} from '@/components/auth-ui';
import {
  PrimaryButton,
  SecondaryButton
} from '@/components/auth-controls';

export default function PendingScreen() {
  const auth = useAuth();

  return (
    <AppScreen>
      <BrandHeader />

      <View style={{
        alignSelf: 'center',
        backgroundColor: '#FEF3C7',
        borderRadius: 50,
        width: 76,
        height: 76,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 25
      }}>
        <Text style={{ fontSize: 35 }}>⌛</Text>
      </View>

      <Heading
        title="Device approval required"
        subtitle="Your device has been registered and is waiting for Super Admin approval."
      />

      <View style={{
        padding: 17,
        backgroundColor: Colors.surface,
        borderColor: Colors.border,
        borderWidth: 1,
        borderRadius: 14,
        marginBottom: 22
      }}>
        <Text style={{
          fontSize: 12,
          color: Colors.secondary,
          marginBottom: 6
        }}>
          Device registration ID
        </Text>

        <Text selectable style={{
          color: Colors.text,
          fontSize: 12,
          fontWeight: '600'
        }}>
          {auth.pendingDeviceId ?? 'Not available'}
        </Text>
      </View>

      <PrimaryButton
        title="Return to sign in"
        onPress={() => void auth.cancelPending().then(() => router.replace('/login'))}
      />

      <SecondaryButton
        title="Check connection"
        onPress={() => void auth.retry()}
      />
    </AppScreen>
  );
}
