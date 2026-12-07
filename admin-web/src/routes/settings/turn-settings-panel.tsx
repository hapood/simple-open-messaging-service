import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Network } from 'lucide-react';
import { toast } from 'sonner';
import type { TurnSettings } from '@/api/turn-settings';
import { useIsSuperAdmin } from '@/hooks/use-me';
import { useSetTurnSettings, useTurnSettings } from '@/hooks/use-turn-settings';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatApiError } from '@/lib/format-error';

/** Neither read the protected settings nor render cached values for other roles. */
export function TurnSettingsPanel() {
  const isSuperAdmin = useIsSuperAdmin();
  return isSuperAdmin ? <AuthorizedTurnSettingsPanel /> : null;
}

function AuthorizedTurnSettingsPanel() {
  const { t } = useTranslation();
  const { data, error, isLoading, refetch } = useTurnSettings(true);
  return (
    <Card className="leading-[20px]">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 leading-[24px]">
          <Network className="size-4" />
          {t('settings.turn.title')}
        </CardTitle>
        <CardDescription className="leading-[20px]">
          {t('settings.turn.desc')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="flex items-center gap-2 leading-[20px]">
            <Loader2 className="size-4 animate-spin" />
            {t('common.loading')}
          </p>
        ) : error ? (
          <div className="flex flex-col gap-3">
            <p role="alert" className="text-destructive leading-[20px]">
              {formatApiError(error)}
            </p>
            <Button
              className="self-start leading-[20px]"
              onClick={() => void refetch()}
            >
              {t('settings.turn.retry')}
            </Button>
          </div>
        ) : data ? (
          <TurnSettingsForm settings={data} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function urlLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function TurnSettingsForm({ settings }: { settings: TurnSettings }) {
  const { t } = useTranslation();
  const mutation = useSetTurnSettings();
  const [stunUrls, setStunUrls] = useState(settings.stunUrls.join('\n'));
  const [turnUrls, setTurnUrls] = useState(settings.turnUrls.join('\n'));
  const [ttlSeconds, setTtlSeconds] = useState(String(settings.ttlSeconds));
  const [restSecret, setRestSecret] = useState('');
  const [clearRelay, setClearRelay] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    const ttl = Number(ttlSeconds);
    const stun = urlLines(stunUrls);
    const turn = clearRelay ? [] : urlLines(turnUrls);
    // Only basic input checks here; the backend owns configuration policy.
    if (!Number.isSafeInteger(ttl) || ttl <= 0) {
      setError(t('settings.turn.invalidTtl'));
      return;
    }
    if (
      stun.some((url) => !/^stuns?:\S+$/.test(url)) ||
      turn.some((url) => !/^turns?:\S+$/.test(url))
    ) {
      setError(t('settings.turn.invalidUrls'));
      return;
    }
    setError(null);
    try {
      const saved = await mutation.mutateAsync({
        stunUrls: stun,
        turnUrls: turn,
        ttlSeconds: ttl,
        ...(clearRelay
          ? { restSecret: null }
          : restSecret !== ''
            ? { restSecret }
            : {}),
      });
      setStunUrls(saved.stunUrls.join('\n'));
      setTurnUrls(saved.turnUrls.join('\n'));
      setTtlSeconds(String(saved.ttlSeconds));
      setRestSecret('');
      setClearRelay(false);
      toast.success(t('settings.turn.saved'));
    } catch (err) {
      setError(formatApiError(err));
    } finally {
      mutation.reset();
    }
  }

  const textareaClass =
    'min-h-[88px] w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm leading-[20px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <fieldset
        disabled={mutation.isPending}
        className="flex min-w-0 flex-col gap-4"
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="turn-stun-urls" className="leading-[20px]">
            {t('settings.turn.stunUrls')}
          </Label>
          <textarea
            id="turn-stun-urls"
            className={textareaClass}
            value={stunUrls}
            onChange={(event) => setStunUrls(event.target.value)}
            aria-describedby="turn-urls-help"
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="turn-relay-urls" className="leading-[20px]">
            {t('settings.turn.turnUrls')}
          </Label>
          <textarea
            id="turn-relay-urls"
            className={textareaClass}
            value={turnUrls}
            disabled={clearRelay}
            onChange={(event) => setTurnUrls(event.target.value)}
            aria-describedby="turn-urls-help"
          />
          <p
            id="turn-urls-help"
            className="text-xs leading-[16px] text-muted-foreground"
          >
            {t('settings.turn.urlsHelp')}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="turn-ttl" className="leading-[20px]">
            {t('settings.turn.ttl')}
          </Label>
          <Input
            id="turn-ttl"
            className="w-48 leading-[20px]"
            type="number"
            min={1}
            step={1}
            required
            value={ttlSeconds}
            onChange={(event) => setTtlSeconds(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm leading-[20px]">
            {t(
              settings.secretConfigured
                ? 'settings.turn.secretConfigured'
                : 'settings.turn.secretNotConfigured',
            )}
          </p>
          <Label htmlFor="turn-rest-secret" className="leading-[20px]">
            {t('settings.turn.newSecret')}
          </Label>
          <Input
            id="turn-rest-secret"
            className="max-w-lg leading-[20px]"
            type="password"
            autoComplete="new-password"
            value={restSecret}
            disabled={clearRelay}
            onChange={(event) => setRestSecret(event.target.value)}
            aria-describedby="turn-secret-help"
          />
          <p
            id="turn-secret-help"
            className="text-xs leading-[16px] text-muted-foreground"
          >
            {t('settings.turn.secretHelp')}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm leading-[20px]">
          <input
            type="checkbox"
            className="size-4"
            checked={clearRelay}
            onChange={(event) => setClearRelay(event.target.checked)}
          />
          {t('settings.turn.clearRelay')}
        </label>
        {clearRelay && (
          <p className="text-sm leading-[20px] text-destructive">
            {t('settings.turn.clearHelp')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm leading-[20px] text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="self-start leading-[20px]">
          {mutation.isPending && <Loader2 className="size-4 animate-spin" />}
          {t('settings.turn.save')}
        </Button>
      </fieldset>
    </form>
  );
}
