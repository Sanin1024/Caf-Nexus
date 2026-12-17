import React from 'react';
import { Redirect } from 'expo-router';
import { Text } from 'react-native';
import { useAuth } from '@/contexts/AuthContext';
import { AppScreen, BrandHeader, LoadingView, ErrorText, Colors } from '@/components/auth-ui';
import { PrimaryButton } from '@/components/auth-controls';

export default function IndexScreen() {
  const auth = useAuth();

  if (auth.status === 'loading') {
    return <LoadingView label="Connecting securely to CaféNexus..." />;
  }

  if (auth.status === 'unavailable') {
    return (
      <AppScreen>
        <BrandHeader />
        <Text style={{ fontSize: 20, fontWeight: '800', color: Colors.text }}>
          Connection unavailable
        </Text>
        <ErrorText message={auth.error} />
        <PrimaryButton title="Try again" onPress={() => void auth.retry()} />
      </AppScreen>
    );
  }

  if (auth.status === 'setup') return <Redirect href="/bootstrap" />;
  if (auth.status === 'signedOut') return <Redirect href="/login" />;
  if (auth.status === 'pending') return <Redirect href="/pending" />;
  if (auth.status === 'signedIn') return <Redirect href="/home" />;

  return null;
}
