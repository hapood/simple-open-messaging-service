import type { MessagePreviewPresentation } from '../../../../../shared/message-preview';

import type { ConversationItem } from '../../services/model';

type Translate = (key: string, params?: Record<string, unknown>) => string;
const keys = {
  photo: 'chat.preview.photo',
  video: 'chat.preview.video',
  file: 'chat.preview.file',
  voice: 'chat.preview.voice',
  'file-set': 'chat.preview.fileGroup',
  contact: 'contactCard.previewLabel',
  history: 'forward.previewLabel',
  system: 'chat.preview.system',
  call: 'call.record.unknown',
  'call-missed': 'call.record.missed',
  'call-failed': 'call.record.failed',
  'call-unreachable': 'call.record.unreachable',
  'call-declined': 'call.record.declined',
  'call-cancelled': 'call.record.cancelled',
} as const;

export function previewPresentation(
  count: number,
  preview: MessagePreviewPresentation | null | undefined,
  translate: Translate,
  status: ConversationItem['lastMessageStatus'],
): string {
  if (count === -1) return translate('threadList.syncing');
  if (status === 'USER_RETRACTION') return translate('chat.messageRetracted');
  if (status === 'MODERATION_REMOVAL')
    return translate('chat.messageRemovedByAdmin');
  if (!preview)
    return count > 0 ? translate('threadList.unreadCount', { count }) : '';
  if (preview.kind === 'text') return preview.text ?? '';
  if (preview.kind === 'file-set' && preview.count !== undefined)
    return translate('chat.preview.fileGroupCount', { count: preview.count });
  const label = translate(keys[preview.kind]);
  return preview.text ? `${label} ${preview.text}` : label;
}
