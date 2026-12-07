import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client } from 'pg';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';

// Load the same plain-JavaScript readers used by the standalone lab runner.
const readerPath = '../dev/federation-lab/p2p/final-audit.mjs';
const { readFederationAuditSnapshot, profileKey } = await import(readerPath);
const client = new Client(readDatabaseOptions());
const node = { name: 'alpha', domain: '' };

beforeAll(async () => {
  await client.connect();
  const home = await client.query(
    'SELECT domain FROM "IdentityNamespace" WHERE id = 0',
  );
  node.domain = home.rows[0].domain;
  await client.query(`
    INSERT INTO "IdentityNamespace" (id, domain, "rootPublicKey", "identityPinnedAt", "signingKeyCreatedAt")
      VALUES (91, 'bravo.test', 'test-key-bravo', now(), 1700000000000),
             (92, 'charlie.test', 'test-key-charlie', now(), 1700000000000);
    INSERT INTO "ProfileNamespace" ("publisherNamespaceId", "profileNamespaceId", domain, "rootPublicKey", expired)
      VALUES (92, 7, 'bravo.test', 'test-key-bravo', false);
    INSERT INTO "Account" (id, account) VALUES (101, 'owner');
    INSERT INTO "GroupAccount" (id, account, "defaultProfileRev") VALUES (201, '!native', 1);
    INSERT INTO "MessageThread" (id, type, "updatedAt", "groupAccount", "groupAccountId", "authorityNamespaceId")
      VALUES (301, 'GROUP', now(), '!native', 201, 0),
             (302, 'GROUP', now(), '!mirror', NULL, 91),
             (303, 'P2P', now(), NULL, NULL, 0);
    INSERT INTO "Profile" ("publisherNamespaceId", account, "profileNamespaceId", "profileRev", "displayName", bio, "generatedAt")
      VALUES (0, '!native', 0, 1, 'Native group', 'Native bio', 1700000000000),
             (91, '!mirror', 0, 2, 'Mirror group', 'Mirror bio', 1700000000000),
             (91, 'remote', 0, 1, 'Remote profile', '', 1700000000000),
             (92, 'remote', 7, 1, 'Remote profile', '', 1700000000000);
    INSERT INTO "GroupMeta" ("threadId", "metaEndId", "profileRev") VALUES (301, 1, 1), (302, 1, 2);
    INSERT INTO "GroupMetaMemberFeed" ("threadId", "feedId", operation, body)
      VALUES (301, 1, 'MEMBER_UPSERT', '{"account":"owner","namespaceId":0,"role":"OWNER","profileRev":1}'),
             (302, 1, 'MEMBER_UPSERT', '{"account":"remote","namespaceId":0,"role":"MEMBER","profileRev":1}');
    INSERT INTO "RelationshipPair" (id, kind, "endpointAType", "endpointAAccount", "endpointANamespaceId",
      "endpointBType", "endpointBAccount", "endpointBNamespaceId", "threadId", active)
      VALUES (401, 'P2P', 'USER', 'owner', 0, 'USER', 'remote', 91, 303, true);
    INSERT INTO "RelationshipIntent" ("authorAccount", "authorNamespaceId", "receiverAccount", "receiverNamespaceId",
      status, "profileNamespaceId", "profileRev", "statusChangedAt", "messageEndSeq", "tombstoneEndSeq")
      VALUES ('remote', 91, 'owner', 0, 'ACCEPTED', 0, 1, now(), 0, 0);
    INSERT INTO "RelationshipRequest" (id, kind, "authorAccount", "authorNamespaceId",
      "receiverAccount", "receiverNamespaceId", "authorProfileNamespaceId", "authorProfileRev",
      status, note, "requestedAt", "expiresAt")
      VALUES (9007199254740993, 'GROUP_APPLICATION', 'remote', 91, '!native', 0,
        0, 1, 'REQUESTED', '', now(), now() + interval '1 day');
    INSERT INTO "Message" ("threadId", seq, "originSeq", "contentType", content, "updatedAt", "creatorAccount", "publisherNamespaceId", "profileNamespaceId", "profileRev", "payloadDigest")
      VALUES (302, 1, 1, 'PURE_TEXT', '{"text":"group"}', now(), 'remote', 91, 0, 1, repeat('a', 64)),
             (303, 1, NULL, 'PURE_TEXT', '{"text":"p2p"}', now(), 'owner', 0, 0, 1, repeat('b', 64));
  `);
});
afterAll(async () => client.end());

it('reads local groups, mirrors, addressed members and separate P2P evidence on the migrated schema', async () => {
  const snapshot = await readFederationAuditSnapshot(
    new Map([['alpha', { node, client }]]),
    {
      users: [`owner@${node.domain}`, 'remote@bravo.test'],
      groups: [
        { address: `!native@${node.domain}` },
        { address: '!mirror@bravo.test' },
      ],
      operations: [],
    },
    { readMediaBytes: false },
  );
  const groups = snapshot.groups.alpha.groups;
  expect(groups.get(`!native@${node.domain}`)).toMatchObject({
    groupId: 301,
    threadId: 301,
    name: 'Native group',
    description: 'Native bio',
    defaultProfileRev: 1,
    requests: [
      {
        memberAddress: 'remote@bravo.test',
        requestId: '9007199254740993',
        direction: 'APPLICATION',
      },
    ],
  });
  expect(groups.get('!mirror@bravo.test')).toMatchObject({
    groupId: 302,
    threadId: 302,
    namespaceId: 91,
    name: 'Mirror group',
    defaultProfileRev: 2,
    roster: [{ address: 'remote@bravo.test', namespaceId: 91, role: 'MEMBER' }],
    messages: [{ sourceNamespaceId: 91, profileNamespaceId: 0 }],
  });
  expect(groups.get('!mirror@bravo.test').roster).toHaveLength(1);
  expect(snapshot.groups.alpha.users.get('remote@bravo.test')).toMatchObject({
    id: null,
    account: 'remote',
  });
  expect([...snapshot.messages.alpha.keys()]).toEqual([
    `!native@${node.domain}`,
    '!mirror@bravo.test',
  ]);
  expect(
    snapshot.messages.alpha.get('!mirror@bravo.test').messages,
  ).toHaveLength(1);
  expect([...snapshot.p2pMessages.alpha.keys()]).toEqual([
    `owner@${node.domain}|remote@bravo.test`,
  ]);
  // Direct and relayed copies of the same immutable revision resolve to one
  // subject entry despite distinct publisher and publisher-local coordinates.
  expect(
    snapshot.profiles.alpha.versions.get(
      profileKey('remote@bravo.test', 1, 91),
    ),
  ).toMatchObject({ displayName: 'Remote profile' });
  expect([...snapshot.profiles.alpha.versions.keys()].sort()).toEqual(
    [
      profileKey(`!native@${node.domain}`, 1, 0),
      profileKey('!mirror@bravo.test', 2, 91),
      profileKey('remote@bravo.test', 1, 91),
    ].sort(),
  );
  expect(snapshot.profiles.alpha.intentRefs[0]).toMatchObject({
    address: 'remote@bravo.test',
    namespaceId: 91,
  });
});
