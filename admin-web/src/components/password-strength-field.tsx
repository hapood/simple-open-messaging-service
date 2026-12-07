import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from 'lucide-react';
import { Input } from '@/components/ui/input';

export const ADMIN_PASSWORD_REGEX = /^[\x21-\x7E]{6,64}$/;

export type PasswordStrengthLevel = 'empty' | 'weak' | 'medium' | 'strong';

export function evaluatePasswordStrength(password: string): {
  level: PasswordStrengthLevel;
  valid: boolean;
  score: number;
} {
  if (!password) return { level: 'empty', valid: false, score: 0 };
  const valid = ADMIN_PASSWORD_REGEX.test(password);
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[.@!#$%^&*()]/.test(password)) score += 1;

  if (!valid || score <= 2) return { level: 'weak', valid, score };
  if (score <= 3) return { level: 'medium', valid, score };
  return { level: 'strong', valid, score };
}

interface PasswordStrengthFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  disabled?: boolean;
  revealed?: boolean;
  onToggleRevealed?: () => void;
}

const STRENGTH_META: Record<
  Exclude<PasswordStrengthLevel, 'empty'>,
  { label: string; barClass: string; widthClass: string }
> = {
  weak: { label: 'Weak', barClass: 'bg-destructive', widthClass: 'w-1/3' },
  medium: { label: 'Medium', barClass: 'bg-amber-500', widthClass: 'w-2/3' },
  strong: { label: 'Strong', barClass: 'bg-emerald-500', widthClass: 'w-full' },
};

export function PasswordStrengthField({
  id,
  label,
  value,
  onChange,
  autoComplete = 'new-password',
  disabled = false,
  revealed = false,
  onToggleRevealed,
}: PasswordStrengthFieldProps) {
  const { t } = useTranslation();
  const result = useMemo(() => evaluatePasswordStrength(value), [value]);
  const strengthLabel = {
    weak: t('setPassword.weak'),
    medium: t('setPassword.medium'),
    strong: t('setPassword.strong'),
  }[result.level === 'empty' ? 'weak' : result.level];

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          type={revealed ? 'text' : 'password'}
          autoComplete={autoComplete}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={onToggleRevealed ? 'pr-10' : undefined}
          required
        />
        {onToggleRevealed && (
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground"
            onClick={onToggleRevealed}
            aria-label={revealed ? t('setPassword.hide') : t('setPassword.show')}
          >
            {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t('setPassword.rule')}</p>
      {result.level !== 'empty' && (
        <div className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full transition-all ${STRENGTH_META[result.level].barClass} ${STRENGTH_META[result.level].widthClass}`}
            />
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {t('setPassword.strength')}: <strong>{strengthLabel}</strong>
            </span>
            <span className={result.valid ? 'text-emerald-600' : 'text-destructive'}>
              {result.valid ? t('setPassword.accepted') : t('setPassword.invalid')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
