export interface NotificationHost {
  answerFocusQueries(resolve: (sessionUuid: string) => number | null | undefined): Promise<() => void>;
  attachClicks(): Promise<void>;
  consumeClick(loginSessionId: string, notificationId: string): Promise<void>;
  homeReady(loginSessionId: string): Promise<void>;
  homeReleased(loginSessionId: string): Promise<void>;
  refreshBadge(sessionUuid: string): Promise<void>;
}

export type HomeNotifications = Pick<NotificationHost, 'homeReady' | 'homeReleased'>;
