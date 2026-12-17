import React from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';

export const Colors = {
  background: '#F7F8FC',
  surface: '#FFFFFF',
  primary: '#4338CA',
  primaryDark: '#312E81',
  text: '#17172B',
  secondary: '#73738A',
  border: '#E5E7F0',
  danger: '#B42318',
  success: '#067647'
};

export function AppScreen({
  children
}: React.PropsWithChildren) {
  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function BrandHeader() {
  return (
    <View style={styles.brand}>
      <View style={styles.logo}>
        <Text style={styles.logoText}>C</Text>
      </View>
      <Text style={styles.brandName}>CaféNexus</Text>
      <Text style={styles.tagline}>One Platform. Every Café.</Text>
    </View>
  );
}

export function Heading({
  title,
  subtitle
}: {
  title: string;
  subtitle: string;
}) {
  return (
    <View style={styles.heading}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.subtitle}>{subtitle}</Text>
    </View>
  );
}

export function LoadingView({ label = 'Please wait...' }: { label?: string }) {
  return (
    <View style={styles.loading}>
      <ActivityIndicator size="large" color={Colors.primary} />
      <Text style={styles.subtitle}>{label}</Text>
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;

  return <Text style={styles.error}>{message}</Text>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safe: { flex: 1, backgroundColor: Colors.background },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
    paddingVertical: 36
  },
  brand: { alignItems: 'center', marginBottom: 42 },
  logo: {
    height: 64,
    width: 64,
    borderRadius: 20,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12
  },
  logoText: { color: '#FFFFFF', fontSize: 36, fontWeight: '800' },
  brandName: { fontSize: 27, fontWeight: '800', color: Colors.text },
  tagline: { fontSize: 13, color: Colors.secondary, marginTop: 5 },
  heading: { marginBottom: 26 },
  title: { fontSize: 25, fontWeight: '800', color: Colors.text },
  subtitle: {
    fontSize: 14,
    lineHeight: 21,
    color: Colors.secondary,
    marginTop: 7
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    backgroundColor: Colors.background
  },
  error: { color: Colors.danger, fontSize: 13, marginTop: 12 }
});
