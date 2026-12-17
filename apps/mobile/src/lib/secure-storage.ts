import * as SecureStore from 'expo-secure-store';

const ACCESS_KEY = 'cafenexus.access_token';
const REFRESH_KEY = 'cafenexus.refresh_token';
const INSTALLATION_KEY = 'cafenexus.installation_id';
const PENDING_DEVICE_KEY = 'cafenexus.pending_device_id';

const SecureOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
};

export async function saveTokens(
  accessToken: string,
  refreshToken: string
): Promise<void> {
  await SecureStore.setItemAsync(ACCESS_KEY, accessToken, SecureOptions);
  await SecureStore.setItemAsync(REFRESH_KEY, refreshToken, SecureOptions);
}

export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS_KEY);
}

export async function getRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH_KEY);
}

export async function clearTokens(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(ACCESS_KEY),
    SecureStore.deleteItemAsync(REFRESH_KEY)
  ]);
}

export async function getInstallationId(): Promise<string | null> {
  return SecureStore.getItemAsync(INSTALLATION_KEY);
}

export async function saveInstallationId(id: string): Promise<void> {
  await SecureStore.setItemAsync(INSTALLATION_KEY, id, SecureOptions);
}

export async function getPendingDeviceId(): Promise<string | null> {
  return SecureStore.getItemAsync(PENDING_DEVICE_KEY);
}

export async function savePendingDeviceId(id: string): Promise<void> {
  await SecureStore.setItemAsync(PENDING_DEVICE_KEY, id, SecureOptions);
}

export async function clearPendingDeviceId(): Promise<void> {
  await SecureStore.deleteItemAsync(PENDING_DEVICE_KEY);
}
