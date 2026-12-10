import { federationLabNodes } from '../topology.mjs';
import { parseContent } from './message-operations.mjs';

function messageAuthor(message) {
  return (
    message.creatorAddress ??
    `${message.creatorAccount}@${message.creatorDomain}`
  );
}

// Message identity uses the author's immutable local seq, never a provisional originSeq.
export function authorIdentity(node, message, messages, key) {
  const actor = messageAuthor(message);
  let seq = message.originSeq;
  if (key?.startsWith('!') && !key.endsWith(`@${node.domain}`)) {
    const authority = federationLabNodes.find(({ domain }) =>
      key.endsWith(`@${domain}`),
    );
    const original = messages?.[authority?.name]
      ?.get(key)
      ?.messages.find(
        (row) =>
          row.seq === message.originSeq &&
          row.creatorAccount === message.creatorAccount,
      );
    // The mirror's originSeq is the authority's publication coordinate. Use
    // that exact row to identify its author; the mirror's display-domain join
    // is not evidence about the authority's upstream publisher coordinates.
    if (original) return authorIdentity(authority, original, messages, key);
    seq = null;
  } else if (actor.endsWith(`@${node.domain}`)) seq = message.seq;
  return {
    actor,
    seq,
  };
}

export function quoteIdentity(node, message, thread, messages, key) {
  const content = parseContent(message.content);
  const quote = content?.quote;
  if (!quote) return null;
  // A server retains the coordinate kind it received or published. originSeq is
  // a coordinate in the retaining server's own timeline and is never rewritten
  // into a local seq; namespaceId qualifies seq inside that publisher
  // namespace; sourceSeq qualifies the containing message's source namespace.
  const namespaceId =
    quote.originSeq !== undefined
      ? 0
      : (quote.namespaceId ??
        (quote.sourceSeq === undefined ? 0 : message.sourceNamespaceId));
  const coordinateSeq =
    quote.originSeq ??
    (quote.namespaceId === undefined
      ? (quote.sourceSeq ?? quote.seq)
      : quote.seq);
  if (coordinateSeq === 0) return { absent: true };
  const target = thread.messages.find((row) =>
    namespaceId === 0
      ? row.seq === coordinateSeq
      : row.sourceNamespaceId === namespaceId &&
        row.originSeq === coordinateSeq,
  );
  if (target) return authorIdentity(node, target, messages, key);
  const sourceDomain =
    message.quoteSourceDomain ??
    (namespaceId === message.sourceNamespaceId
      ? message.sourceDomain
      : undefined);
  const publisher = federationLabNodes.find(
    ({ domain }) => domain === sourceDomain,
  );
  const source =
    namespaceId !== 0 &&
    publisher &&
    Number.isSafeInteger(coordinateSeq) &&
    coordinateSeq > 0
      ? messages?.[publisher.name]
          ?.get(key)
          ?.messages.find(({ seq }) => seq === coordinateSeq)
      : null;
  if (source) return authorIdentity(publisher, source, messages, key);
  // Preserve unresolved coordinates; never collapse different missing references.
  return {
    unresolved: true,
    node: node.name,
    seq: quote.seq,
    sourceDomain,
    sourceSeq: namespaceId === 0 ? undefined : coordinateSeq,
  };
}

export function permitsAbsentWithdrawal({
  nodeName,
  thread,
  messages,
  key,
  actor,
  authorSeq,
}) {
  const authorityDomain = key.startsWith('!')
    ? key.slice(key.lastIndexOf('@') + 1)
    : actor.slice(actor.lastIndexOf('@') + 1);
  const authority = federationLabNodes.find(
    ({ domain }) => domain === authorityDomain,
  );
  if (!authority || authority.name === nodeName) return false;
  const authorityThread = messages[authority.name]?.get(key);
  const original = authorityThread?.messages.find((row) => {
    const identity = authorIdentity(authority, row, messages, key);
    return identity.actor === actor && identity.seq === authorSeq;
  });
  const state = thread.syncState;
  // activeGapId and deletionRecoveryThroughSeq were removed from the sync row.
  // A caught-up mirror with no pending history range may omit a withdrawn
  // message it never materialized. An explicit recovery cursor still means
  // that history must be present.
  return Boolean(
    original?.isDeleted &&
      authorityThread.deletedSeqs.has(original.seq) &&
      state != null &&
      state.activeGapId == null &&
      Array.isArray(thread.historyRanges) &&
      thread.historyRanges.every(
        (range) =>
          range.namespaceId !== state.namespaceId ||
          range.state !== 'PENDING',
      ) &&
      state.messageProcessedThroughSeq >= state.messageTargetSeq &&
      state.messageProcessedThroughSeq >= original.seq &&
      state.deletionProcessedThroughSeq >= state.deletionTargetSeq &&
      state.deletionRecoveryThroughSeq == null,
  );
}
