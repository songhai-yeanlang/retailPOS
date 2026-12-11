export type UserRole = 'owner' | 'manager' | 'cashier';

export interface AuthUser {
  id: number;
  fullName: string;
  username: string;
  email: string | null;
  role: UserRole;
}

export interface JwtTokenPayload {
  sub: string;
  username: string;
  role: UserRole;
  tokenVersion: number;
  type: 'access' | 'refresh';
  jti?: string;
  iat?: number;
  exp?: number;
}
