import React, { useState } from 'react';
import { router } from 'expo-router';
import { Text } from 'react-native';

import { useAuth } from '@/contexts/AuthContext';
import { ApiError } from '@/lib/api';
import {
  AppScreen,
  BrandHeader,
  Heading,
  ErrorText,
  Colors
} from '@/components/auth-ui';
import {
  FormField,
  PrimaryButton
} from '@/components/auth-controls';

export default function LoginScreen() {
  const auth = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleLogin() {
    setError(null);

    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }

    setLoading(true);

    try {
      await auth.login(email, password);
      router.replace('/home');
    } catch (requestError) {
      if (
        requestError instanceof ApiError &&
        requestError.code === 'DEVICE_PENDING_APPROVAL'
      ) {
        router.replace('/pending');
      } else {
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Login failed.'
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppScreen>
      <BrandHeader />

      <Heading
        title="Welcome back"
        subtitle="Sign in to manage your café operations."
      />

      <FormField
        label="Email address"
        value={email}
        onChangeText={setEmail}
        placeholder="you@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
      />

      <FormField
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder="Enter your password"
        secureTextEntry
        autoCapitalize="none"
      />

      <ErrorText message={error} />

      <PrimaryButton
        title="Sign in"
        onPress={() => void handleLogin()}
        loading={loading}
      />

      <Text style={{
        textAlign: 'center',
        color: Colors.secondary,
        fontSize: 12,
        marginTop: 24,
        lineHeight: 19
      }}>
        Only authorized CaféNexus users can sign in.
        New devices require Super Admin approval.
      </Text>
    </AppScreen>
  );
}
