import { describe, expect, it } from 'vitest';
import {
  parseContactCard,
  parseLinkCard,
  type ContactCard,
} from './card-content';

describe('stored message cards', () => {
  const contact: ContactCard = {
    account: '!team',
    domain: 'example.org',
    publicKey: 'key',
    displayName: 'Team',
    bio: '',
    avatar: 'digest',
  };
  it('keeps contact snapshot text and address', () => {
    expect(parseContactCard(JSON.stringify(contact))).toEqual(contact);
  });
  it('does not activate malformed contact addresses', () => {
    for (const patch of [
      { domain: ' ' },
      { publicKey: null },
      { account: 2 },
      { bio: false },
    ]) {
      expect(
        parseContactCard(JSON.stringify({ ...contact, ...patch })),
      ).toBeNull();
    }
    expect(parseContactCard('null')).toBeNull();
  });
  it('shows bare, optimistic and canonical links', () => {
    const url = 'https://www.example.org';
    expect(parseLinkCard(url).title).toBe(url);
    expect(parseLinkCard(JSON.stringify({ url })).title).toBe(url);
    const rich = {
      url,
      title: 'Page',
      description: 'Body',
      siteName: 'Site',
      image: 'digest',
    };
    expect(parseLinkCard(JSON.stringify(rich))).toMatchObject(rich);
  });
  it('does not pass malformed metadata to the source or asset resolvers', () => {
    expect(
      parseLinkCard('{"url":42,"image":[],"siteName":true}'),
    ).toMatchObject({
      url: '',
      image: undefined,
      siteName: undefined,
    });
    expect(parseLinkCard('null').url).toBe('');
  });
});
