export interface NotificationHost {
  attachClicks(): Promise<void>;
  consumeClick(loginSessionId: string, notificationId: string): Promise<void>;
  homeReady(loginSessionId: string): Promise<void>;
  homeReleased(loginSessionId: string): Promise<void>;
  refreshBadge(sessionUuid: string, userId: number): Promise<void>;
}

export type HomeNotifications = Pick<NotificationHost, 'homeReady' | 'homeReleased'>;
