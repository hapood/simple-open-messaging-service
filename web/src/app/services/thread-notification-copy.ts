import en from '../i18n/en.json';
import zh from '../i18n/zh-CN.json';
import type { ThreadNotificationCopy } from './thread-notification';

/** Worker-safe localization; semantic preview kinds never inspect literal user text. */
export function threadNotificationCopy(
  language: string,
): ThreadNotificationCopy {
  const locale = language.startsWith('zh') ? zh : en;
  return {
    lang: language,
    privateBody: locale.settings.notifNewMessage,
    retracted: locale.chat.messageRetracted,
    removed: locale.chat.messageRemovedByAdmin,
    syncing: locale.threadList.syncing,
    unread: locale.threadList.unreadCount,
    previews: {
      photo: locale.chat.preview.photo,
      video: locale.chat.preview.video,
      file: locale.chat.preview.file,
      voice: locale.chat.preview.voice,
      'file-set': locale.chat.preview.fileGroupCount,
      contact: locale.contactCard.previewLabel,
      history: locale.forward.previewLabel,
      system: locale.chat.preview.system,
      call: locale.call.record.unknown,
      'call-missed': locale.call.record.missed,
      'call-failed': locale.call.record.failed,
      'call-unreachable': locale.call.record.unreachable,
      'call-declined': locale.call.record.declined,
      'call-cancelled': locale.call.record.cancelled,
    },
  };
}
