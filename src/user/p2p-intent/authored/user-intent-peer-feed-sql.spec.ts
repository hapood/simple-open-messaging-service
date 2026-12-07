import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { userIntentAcceptanceSql } from './user-intent-acceptance-sql.js';
import { userIntentRevocationSql } from './user-intent-revocation-sql.js';
import { userIntentRequestSql } from './user-intent-request-sql.js';
import { userIntentPeerWriteSql } from './user-intent-peer-feed-sql.js';

import { relationshipIntentPromotionSql } from '../../../common/sql/authored-relationship-intent-sql.js';

const dialect = new PgDialect();

describe('local P2P promotion heads', () => {
  it.each([0, 7])('refreshes only local author namespace %i', (namespaceId) => {
    const query = dialect.sqlToQuery(
      relationshipIntentPromotionSql({
        author: { account: 'alice', namespaceId },
        receiver: { account: 'bob', namespaceId: 0 },
        localHeadThreadId: 20,
      }),
    ).sql;
    expect(query.includes('MAX(m.seq)')).toBe(namespaceId === 0);
    expect(query.includes('MAX(d."deletionSeq")')).toBe(namespaceId === 0);
    if (namespaceId === 0) {
      expect(query).toContain('m."contentType" <> \'SYSTEM\'');
      expect(query).toContain('d."publisherNamespaceId" = 0');
    }
  });

  it('uses the same local tombstone filter for promotion and peer publication', () => {
    const promotion = dialect.sqlToQuery(
      relationshipIntentPromotionSql({
        author: { account: 'alice', namespaceId: 0 },
        receiver: { account: 'bob', namespaceId: 7 },
        localHeadThreadId: 20,
      }),
    ).sql;
    const publication = dialect.sqlToQuery(
      userIntentPeerWriteSql({
        pairId: 10n,
        threadId: 20,
        namespaceId: 7,
        actorAccount: 'alice',
        actorNamespaceId: 0,
        targetAccount: 'bob',
        targetNamespaceId: 7,
        ownState: 'accepted',
        revoked: false,
        always: true,
        resultName: 'peer_result',
      }),
    ).sql;
    const tombQuery = (query: string) =>
      query
        .match(
          /SELECT MAX\(d\."deletionSeq"\)[\s\S]*?d\."publisherNamespaceId" = 0/,
        )?.[0]
        .replace(/\$\d+/g, '$thread')
        .replace(/\s+/g, ' ');
    expect(tombQuery(promotion)).toBeDefined();
    expect(tombQuery(promotion)).toEqual(tombQuery(publication));
  });

  it('leaves group promotions unchanged without the P2P opt-in', () => {
    const query = dialect.sqlToQuery(
      relationshipIntentPromotionSql({
        author: { account: 'alice', namespaceId: 0 },
        receiver: { account: '!group', namespaceId: 0 },
      }),
    ).sql;
    expect(query).not.toContain('"messageEndSeq"');
    expect(query).not.toContain('"tombstoneEndSeq"');
  });
});

describe('protocol statements without client intent replication', () => {
  it.each([0, 7])(
    'keeps protocol and thread effects for namespace %i',
    (targetNamespaceId) => {
      const input = {
        pairId: 10n,
        threadId: 20,
        namespaceId: targetNamespaceId,
        actorAccount: 'alice',
        actorNamespaceId: 0,
        targetAccount: 'bob',
        targetNamespaceId,
      };
      const request = dialect.sqlToQuery(
        userIntentRequestSql({
          ...input,
          note: 'hello',
          statusChangedAt: new Date(1000),
          expiresAt: new Date(2000),
          snapshot: { displayName: 'Bob', avatar: null },
        }),
      ).sql;
      const acceptanceQuery = dialect.sqlToQuery(
        userIntentAcceptanceSql({
          ...input,
          note: '',
          acceptedAt: new Date(1500),
        }),
      );
      const acceptance = acceptanceQuery.sql;
      const revocation = dialect.sqlToQuery(
        userIntentRevocationSql({
          ...input,
          localActorId: 1,
          localTargetId: targetNamespaceId === 0 ? 2 : null,
        }),
      ).sql;
      for (const statement of [request, acceptance, revocation]) {
        expect(statement).toContain('"RelationshipIntent"');
        expect(statement).not.toContain('"ClientStateFeed"');
        expect(statement).not.toContain('"compactionKey"');
        expect(statement).not.toContain('snapshot');
        if (targetNamespaceId !== 0)
          expect(statement).toContain('"PeerStateFeed"');
        else expect(statement).not.toContain('"PeerStateFeed"');
      }
      expect(acceptance).toContain('FRIEND_ADDED');
      expect(acceptance).toContain('"ThreadAudience"');
      expect(acceptanceQuery.params).toContain('FAN_OUT_THREAD_CONTENT');
      expect(revocation).toContain('FRIEND_REMOVED');
      expect(revocation).toContain('"authorizationEpoch"');
      expect(revocation).toContain('FAN_OUT_ACCOUNT_THREAD_CONTENT');
    },
  );
});
