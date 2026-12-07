import { request } from '@/api/client';

/** The read model deliberately contains no stored REST secret. */
export interface TurnSettings {
  stunUrls: string[];
  turnUrls: string[];
  ttlSeconds: number;
  secretConfigured: boolean;
}

export interface SetTurnSettings {
  stunUrls: string[];
  turnUrls: string[];
  ttlSeconds: number;
  /** Omit to retain the stored secret; null explicitly clears it. */
  restSecret?: string | null;
}

export function getTurnSettings(): Promise<TurnSettings> {
  return request<TurnSettings>('/admin/settings/turn');
}

export function setTurnSettings(value: SetTurnSettings): Promise<TurnSettings> {
  return request<TurnSettings>('/admin/settings/turn/set', value);
}
