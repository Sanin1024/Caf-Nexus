export type AppRole =
  | 'SUPER_ADMIN'
  | 'SHOP_OWNER'
  | 'PURCHASE_MANAGER'
  | 'STAFF'
  | 'AUDITOR';

export interface AuthContext {
  userId: string;
  deviceId: string;
  sessionId: string;
  role: AppRole;
  branchId: string | null;
  fullName: string;
  email: string;
}
