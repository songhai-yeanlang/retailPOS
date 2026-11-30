export type SortOrder = 'asc' | 'desc';

export type PaymentMethodType = 'cash' | 'qr' | 'card' | 'other';

export interface RequestMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}
