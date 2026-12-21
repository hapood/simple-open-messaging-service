/** Client-owned presentation model assembled from committed message and request attention. */

import type { NotificationTarget } from '../../../../shared/notification-target';
import type { NotificationOpening } from '../../../../shared/notification-opening';

/** A committed local change; the executor derives presentation from its database. */
export interface NotificationTargetChange {
  userId: number;
  target: NotificationTarget;
}

export interface NotificationDescriptor {
  /** Presentation kind; navigation uses the separately validated target payload. */
  kind: string;
  title: string;
  body: string;
  /** Unread count represented by this notification. Dismissal never changes its query range. */
  count: number;
  /** The locale used for client-authored notification copy. */
  lang: string;
  /** Client-selected notification icon; null lets the platform use its default. */
  icon: string | null;
  /** Quiet update (no sound). */
  silent: boolean;
  /** Controls whether message content or a private summary is shown. */
  previewMode: 'message' | 'private';
  /** Internal destination contract: thread openings require their refresh ceiling. */
  data: NotificationOpening;
}
