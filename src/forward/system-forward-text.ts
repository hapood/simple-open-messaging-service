import { sql } from 'drizzle-orm';
import {
  parseSystemMessageContent,
  type SystemEventAddress,
  type SystemMessageContent,
} from '../../shared/system-message-content.js';
import { stringifyTextMessageContent } from '../../shared/text-message-content.js';
import { escapePlainText } from '../common/message-entity.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import type { DatabaseService } from '../database/database.service.js';

function participants(
  event: SystemMessageContent,
): readonly SystemEventAddress[] {
  switch (event.type) {
    case 'GROUP_CREATED':
      return [event.creator];
    case 'GROUP_JOINED':
    case 'GROUP_LEFT':
      return event.members;
    case 'GROUP_DISSOLVED':
      return [];
    case 'GROUP_ADMIN_GRANTED':
    case 'GROUP_ADMIN_REVOKED':
      return [event.member];
    case 'GROUP_OWNER_TRANSFERRED':
      return [event.previousOwner, event.newOwner];
    case 'FRIEND_REMOVED':
    case 'FRIEND_ADDED':
      return event.participants;
    case 'CALL_ENDED':
      return [event.caller, event.callee];
  }
}

function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const units = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) units.unshift(Math.floor(seconds / 3600));
  return units.map((n) => String(n).padStart(2, '0')).join(':');
}

function describeEvent(event: SystemMessageContent, names: string[]): string {
  const [first, second] = names;
  switch (event.type) {
    case 'FRIEND_ADDED':
      return `${first} and ${second} became friends.`;
    case 'FRIEND_REMOVED': {
      const index = event.participants.findIndex(
        (p) =>
          p.account === event.initiator.account &&
          p.publisherNamespaceId === event.initiator.publisherNamespaceId &&
          p.profileNamespaceId === event.initiator.profileNamespaceId,
      );
      return index < 0
        ? `${first} and ${second} are no longer friends.`
        : `${names[index]} removed ${names[1 - index]} as a friend.`;
    }
    case 'GROUP_CREATED':
      return `${first} created the group.`;
    case 'GROUP_LEFT':
    case 'GROUP_JOINED': {
      const extra = event.totalCount - names.length;
      if (extra) names.push(`${extra} ${extra === 1 ? 'other' : 'others'}`);
      const list =
        names.length === 1
          ? first
          : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
      return `${list} ${event.type === 'GROUP_LEFT' ? 'left' : 'joined'} the group.`;
    }
    case 'GROUP_ADMIN_GRANTED':
      return `${first} became a group administrator.`;
    case 'GROUP_ADMIN_REVOKED':
      return `${first} is no longer a group administrator.`;
    case 'GROUP_OWNER_TRANSFERRED':
      return `${first} transferred group ownership to ${second}.`;
    case 'GROUP_DISSOLVED':
      return 'The group was dissolved.';
    case 'CALL_ENDED': {
      const kind = event.mediaType === 'VIDEO' ? 'video call' : 'voice call';
      const call = `${kind[0].toUpperCase()}${kind.slice(1)} between ${first} and ${second}`;
      switch (event.outcome) {
        case 'completed':
          return `${call} · ${duration(event.endedAt - event.connectedAt!)}`;
        case 'cancelled':
          return `${first} canceled a ${kind} to ${second}.`;
        case 'declined':
          return `${second} declined a ${kind} from ${first}.`;
        case 'missed':
          return `Missed ${kind} from ${first} to ${second}.`;
        case 'failed':
          return `${call} failed.`;
        case 'unreachable':
          return `${call} failed because ${second} was unreachable.`;
      }
    }
  }
}

/** Resolve only the event's pinned revisions and namespace bindings, never recipient aliases. */
export async function systemForwardText(
  db: DatabaseService['db'],
  content: string,
): Promise<string> {
  const event = parseSystemMessageContent(content);
  if (!event)
    throw new BusinessException(
      BusinessCode.FORWARD_INVALID_BUNDLE,
      'invalid system event',
    );
  const addresses = participants(event);
  const names: string[] = [];
  if (addresses.length) {
    const values = addresses.map(
      (p, i) =>
        sql`(${i}::int, ${p.account}::text, ${p.publisherNamespaceId}::bigint, ${p.profileNamespaceId}::bigint, ${p.profileRev}::bigint)`,
    );
    const { rows } = await db.execute<{
      displayName: string | null;
      domain: string | null;
    }>(sql`
      SELECT p."displayName", n.domain
      FROM (VALUES ${sql.join(values, sql`, `)}) AS a(ord, account, publisher, namespace, rev)
      LEFT JOIN LATERAL (
        SELECT snapshot."displayName" FROM "Profile" snapshot
        WHERE snapshot.account = a.account
          AND snapshot."publisherNamespaceId" = a.publisher
          AND snapshot."profileNamespaceId" = a.namespace
          AND (a.rev = 0 OR snapshot."profileRev" = a.rev)
        ORDER BY snapshot."profileRev" DESC LIMIT 1
      ) p ON true
      LEFT JOIN "ProfileNamespace" n ON n."publisherNamespaceId" = a.publisher AND n."profileNamespaceId" = a.namespace
      ORDER BY a.ord
    `);
    if (rows.length !== addresses.length)
      throw new Error('Unexpected system participant lookup cardinality');
    for (const [i, { account }] of addresses.entries()) {
      const { displayName, domain } = rows[i];
      names.push(
        displayName?.trim() ||
          (domain?.trim() ? `${account}@${domain.trim()}` : account),
      );
    }
  }
  return stringifyTextMessageContent({
    text: escapePlainText(describeEvent(event, names)),
  });
}
