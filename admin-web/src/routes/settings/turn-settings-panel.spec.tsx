import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import i18n, { changeAppLanguage, i18nReady } from '@/i18n';
import { CODE } from '@/lib/constants';
import type { TurnSettings } from '@/api/turn-settings';
import { TurnSettingsPanel } from './turn-settings-panel';

const identity = vi.hoisted(() => ({
  role: 'SUPER_ADMIN' as string | undefined,
}));
vi.mock('@/hooks/use-me', () => ({
  useIsSuperAdmin: () => identity.role === 'SUPER_ADMIN',
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const initial: TurnSettings = {
  stunUrls: ['stun:stun.example.com:3478'],
  turnUrls: ['turn:relay.example.com:3478?transport=udp'],
  ttlSeconds: 3600,
  secretConfigured: true,
};
let saved: Record<string, unknown> | undefined;
let failSave = false;
let failRead = false;
let client: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  await i18nReady;
  await changeAppLanguage('en');
  identity.role = 'SUPER_ADMIN';
  saved = undefined;
  failSave = false;
  failRead = false;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  fetchMock = vi.fn(async (url: string, options: RequestInit) => {
    expect(options.method).toBe('POST');
    if (url.endsWith('/admin/settings/turn/set')) {
      saved = JSON.parse(options.body as string);
      return new Response(
        JSON.stringify(
          failSave
            ? {
                code: CODE.VALIDATION_FAILED,
                message: 'Raw backend validation error',
              }
            : {
                code: CODE.OK,
                data: {
                  stunUrls: saved!.stunUrls,
                  turnUrls: saved!.turnUrls,
                  ttlSeconds: saved!.ttlSeconds,
                  secretConfigured: saved!.restSecret !== null,
                },
              },
        ),
        { status: 200 },
      );
    }
    expect(url).toMatch(/\/admin\/settings\/turn$/);
    expect(options.body).toBeUndefined();
    return new Response(
      JSON.stringify(
        failRead
          ? { code: CODE.FORBIDDEN, message: 'Raw forbidden error' }
          : { code: CODE.OK, data: initial },
      ),
      { status: 200 },
    );
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function mount() {
  return render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <TurnSettingsPanel />
      </I18nextProvider>
    </QueryClientProvider>,
  );
}
async function ready() {
  mount();
  return screen.findByLabelText('Credential lifetime (seconds)');
}
function submit() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Save call connectivity' }),
  );
}

describe('TURN settings', () => {
  it('sends URL arrays and ttlSeconds without clearing an untouched secret', async () => {
    const ttl = await ready();
    fireEvent.change(ttl, { target: { value: '7200' } });
    fireEvent.change(screen.getByLabelText('STUN URLs'), {
      target: {
        value: ' stun:one.example.com \n\nstuns:two.example.com:5349\n',
      },
    });
    expect(screen.getByLabelText('New REST shared secret')).toHaveValue('');
    submit();
    await waitFor(() =>
      expect(saved).toEqual({
        stunUrls: ['stun:one.example.com', 'stuns:two.example.com:5349'],
        turnUrls: initial.turnUrls,
        ttlSeconds: 7200,
      }),
    );
    expect(saved).not.toHaveProperty('restSecret');
  });

  it('replaces a secret explicitly, clears the input after success, and omits it on the next save', async () => {
    await ready();
    const secret = screen.getByLabelText('New REST shared secret');
    expect(secret).toHaveAttribute('type', 'password');
    fireEvent.change(secret, { target: { value: 'replacement-secret' } });
    submit();
    await waitFor(() => expect(secret).toHaveValue(''));
    expect(saved).toMatchObject({ restSecret: 'replacement-secret' });
    await waitFor(() =>
      expect(client.getMutationCache().getAll()).toHaveLength(0),
    );
    submit();
    await waitFor(() => expect(saved).not.toHaveProperty('restSecret'));
  });

  it('explicitly disables TURN with null and empty relay URLs, retaining STUN and TTL', async () => {
    await ready();
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Disable TURN and clear the saved secret on save',
      }),
    );
    expect(screen.getByLabelText('TURN URLs')).toBeDisabled();
    expect(screen.getByLabelText('New REST shared secret')).toBeDisabled();
    submit();
    await waitFor(() =>
      expect(saved).toEqual({
        stunUrls: initial.stunUrls,
        turnUrls: [],
        ttlSeconds: 3600,
        restSecret: null,
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('TURN URLs')).toHaveValue(''),
    );
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('can cancel disabling before save without losing relay URLs or clearing the secret', async () => {
    await ready();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('checkbox'));
    submit();
    await waitFor(() =>
      expect(saved).toEqual({
        stunUrls: initial.stunUrls,
        turnUrls: initial.turnUrls,
        ttlSeconds: 3600,
      }),
    );
  });

  it.each(['ADMIN', 'VIEWER', undefined])(
    'does not fetch or expose cached TURN settings for role %s',
    async (role) => {
      identity.role = role;
      client.setQueryData(['admin', 'settings', 'turn'], initial);
      mount();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('TURN URLs')).not.toBeInTheDocument();
    },
  );

  it('blocks malformed URL submissions without sending a mutation', async () => {
    await ready();
    fireEvent.change(screen.getByLabelText('TURN URLs'), {
      target: { value: 'https://relay.example.com' },
    });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n.t('settings.turn.invalidUrls'),
    );
    expect(saved).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['0', '1.5', ''])(
    'blocks invalid TTL %s without sending a mutation',
    async (value) => {
      const ttl = await ready();
      fireEvent.change(ttl, { target: { value } });
      fireEvent.submit(ttl.closest('form')!);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n.t('settings.turn.invalidTtl'),
      );
      expect(saved).toBeUndefined();
    },
  );

  it.each(['en', 'zh-CN'] as const)(
    'localizes backend save errors in %s and preserves the unsaved secret for retry',
    async (language) => {
      failSave = true;
      await changeAppLanguage(language);
      mount();
      const secret = await screen.findByLabelText(
        i18n.t('settings.turn.newSecret'),
      );
      fireEvent.change(secret, { target: { value: 'retry-secret' } });
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('settings.turn.save') }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent(
        i18n.t('errors.biz.validation'),
      );
      expect(secret).toHaveValue('retry-secret');
      expect(saved).toMatchObject({ restSecret: 'retry-secret' });
      failSave = false;
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('settings.turn.save') }),
      );
      await waitFor(() => expect(secret).toHaveValue(''));
    },
  );

  it('does not allow saving a failed read and supports an explicit reload', async () => {
    failRead = true;
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      i18n.t('errors.biz.forbidden'),
    );
    expect(
      screen.queryByRole('button', { name: 'Save call connectivity' }),
    ).not.toBeInTheDocument();
    failRead = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading' }));
    await screen.findByLabelText('TURN URLs');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
