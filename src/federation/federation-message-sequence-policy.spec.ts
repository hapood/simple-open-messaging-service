import { describe, expect, it } from 'vitest';
import {
  calculatePublisherReservationOffset,
  mapFederationOriginSequence,
} from './federation-message-sequence-policy.js';

describe('calculatePublisherReservationOffset', () => {
  it.each([0, 10])(
    'initializes without an anchor after local tail %i',
    (curSeq) => {
      expect(
        calculatePublisherReservationOffset({
          firstOriginSeq: 1,
          curSeq,
        }),
      ).toBe(curSeq);
    },
  );

  it('computes curSeq + 1 - firstOriginSeq without an extra slot', () => {
    const offset = calculatePublisherReservationOffset({
      firstOriginSeq: 101,
      curSeq: 111,
    });
    expect(offset).toBe(11);
    expect(101 + offset).toBe(112);
    expect(102 + offset).toBe(113);
  });

  it.each([
    { firstOriginSeq: 0, curSeq: 0 },
    { firstOriginSeq: 1, curSeq: -1 },
    { firstOriginSeq: 1.5, curSeq: 0 },
    { firstOriginSeq: 1, curSeq: Number.MAX_SAFE_INTEGER },
    { firstOriginSeq: 1, curSeq: Number.MAX_SAFE_INTEGER - 1 },
  ])('rejects invalid or exhausted reservation coordinates: %j', (params) => {
    expect(() => calculatePublisherReservationOffset(params)).toThrow();
  });

  it.each([
    { firstOriginSeq: 101, curSeq: 50 },
    // An echoed local send can advance the peer cursor without growing the
    // local tail. The peer's next authored message must still be reservable.
    { firstOriginSeq: 9, curSeq: 7 },
  ])(
    'preserves publisher coordinates when its cursor leads the local tail: %j',
    (params) => {
      const offset = calculatePublisherReservationOffset(params);
      expect(offset).toBe(0);
      expect(
        mapFederationOriginSequence(params.firstOriginSeq, {
          kind: 'MAP_ORIGIN',
          beforeSeq: params.firstOriginSeq + 2,
          throughSeq: params.firstOriginSeq,
          messageSeqOffset: offset,
        }),
      ).toBe(params.firstOriginSeq);
    },
  );
});

describe('mapFederationOriginSequence', () => {
  it('maps an origin coordinate inside the frozen reverse window', () => {
    expect(
      mapFederationOriginSequence(70, {
        kind: 'MAP_ORIGIN',
        beforeSeq: 100,
        throughSeq: 40,
        messageSeqOffset: 7,
      }),
    ).toBe(77);
  });

  it('rejects the exclusive before coordinate', () => {
    expect(() =>
      mapFederationOriginSequence(100, {
        kind: 'MAP_ORIGIN',
        beforeSeq: 100,
        messageSeqOffset: 0,
      }),
    ).toThrow('must be less than the reverse before cursor');
  });

  it('rejects a coordinate older than through', () => {
    expect(() =>
      mapFederationOriginSequence(39, {
        kind: 'MAP_ORIGIN',
        beforeSeq: 100,
        throughSeq: 40,
        messageSeqOffset: 0,
      }),
    ).toThrow('must not precede the reverse through cursor');
  });
});
