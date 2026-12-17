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
import { PrimaryButton } from '@/components/auth-controls';

const RoleLabels: Record<string, string> = {
  SUPER_ADMIN: 'Super Administrator',
  SHOP_OWNER: 'Shop Owner',
  PURCHASE_MANAGER: 'Purchase Manager',
  STAFF: 'Staff Member',
  AUDITOR: 'Auditor'
};

export default function HomeScreen() {
  const auth = useAuth();

  async function handleLogout() {
    await auth.logout();
    router.replace('/login');
  }

  return (
    <AppScreen>
      <BrandHeader />

      <Heading
        title={`Hello, ${auth.user?.fullName ?? 'User'}`}
        subtitle="Welcome to your CaféNexus workspace."
      />

      <View style={{
        backgroundColor: Colors.surface,
        padding: 20,
        borderRadius: 17,
        borderWidth: 1,
        borderColor: Colors.border
      }}>
        <Text style={{
          fontSize: 12,
          color: Colors.secondary,
          marginBottom: 7
        }}>
          YOUR ACCOUNT
        </Text>

        <Text style={{
          color: Colors.text,
          fontSize: 19,
          fontWeight: '800'
        }}>
          {RoleLabels[auth.user?.role ?? ''] ?? auth.user?.role}
        </Text>

        <Text style={{
          color: Colors.secondary,
          fontSize: 13,
          marginTop: 7
        }}>
          {auth.user?.email}
        </Text>

        <Text style={{
          color: Colors.secondary,
          fontSize: 12,
          marginTop: 8
        }}>
          Branch: {auth.user?.branchId ?? 'Central Administration'}
        </Text>
      </View>

      <View style={{
        backgroundColor: '#EEF2FF',
        padding: 18,
        borderRadius: 14,
        marginTop: 20
      }}>
        <Text style={{
          color: Colors.primaryDark,
          fontWeight: '800',
          fontSize: 15
        }}>
          Authentication successful
        </Text>

        <Text style={{
          color: Colors.primaryDark,
          fontSize: 13,
          lineHeight: 20,
          marginTop: 6
        }}>
          Your account and registered device are authorized.
          Role-specific dashboards will be introduced in the next phase.
        </Text>
      </View>

      <PrimaryButton
        title="Sign out"
        onPress={() => void handleLogout()}
      />
    </AppScreen>
  );
}
