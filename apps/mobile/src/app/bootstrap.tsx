import React, { useState } from 'react';
import { router } from 'expo-router';
import { Text } from 'react-native';

import { useAuth } from '@/contexts/AuthContext';
import { AppScreen, BrandHeader, Heading, ErrorText, Colors } from '@/components/auth-ui';
import { FormField, PrimaryButton } from '@/components/auth-controls';

export default function BootstrapScreen() {
  const auth = useAuth();

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleBootstrap() {
    setError(null);

    if (!email.trim() || !fullName.trim() || !password || !secret) {
      setError('Complete all fields.');
      return;
    }

    if (password.length < 12) {
      setError('Password must contain at least 12 characters.');
      return;
    }

    setLoading(true);

    try {
      await auth.bootstrap(email, fullName, password, secret);
      router.replace('/home');
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Initial setup failed.'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppScreen>
      <BrandHeader />

      <Heading
        title="Initial setup"
        subtitle="Create the first Super Admin account for CaféNexus."
      />

      <FormField
        label="Full name"
        value={fullName}
        onChangeText={setFullName}
        placeholder="Administrator name"
      />

      <FormField
        label="Email address"
        value={email}
        onChangeText={setEmail}
        placeholder="admin@example.com"
        keyboardType="email-address"
        autoCapitalize="none"
      />

      <FormField
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder="At least 12 characters"
        secureTextEntry
        autoCapitalize="none"
      />

      <FormField
        label="One-time bootstrap secret"
        value={secret}
        onChangeText={setSecret}
        placeholder="Enter the server bootstrap secret"
        secureTextEntry
        autoCapitalize="none"
      />

      <ErrorText message={error} />

      <PrimaryButton
        title="Create Super Admin"
        onPress={() => void handleBootstrap()}
        loading={loading}
      />

      <Text style={{
        color: Colors.secondary,
        fontSize: 12,
        textAlign: 'center',
        lineHeight: 19,
        marginTop: 20
      }}>
        This setup is available only before the first user account is created.
        Keep the bootstrap secret private.
      </Text>
    </AppScreen>
  );
}
