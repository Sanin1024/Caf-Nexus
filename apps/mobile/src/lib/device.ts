import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import {
  getInstallationId,
  saveInstallationId
} from './secure-storage';

export interface DevicePayload {
  installationId: string;
  deviceName: string;
  platform: 'ANDROID' | 'IOS';
}

export async function getDevicePayload(): Promise<DevicePayload> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    throw new Error('CaféNexus authentication requires an Android or iOS device.');
  }

  let installationId = await getInstallationId();

  if (!installationId) {
    installationId = Crypto.randomUUID();
    await saveInstallationId(installationId);
  }

  return {
    installationId,
    deviceName: Device.deviceName ?? Device.modelName ?? 'Unknown device',
    platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID'
  };
}
