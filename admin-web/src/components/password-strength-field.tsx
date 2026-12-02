import { useMemo } from 'react';

export const ADMIN_PASSWORD_REGEX = /^[a-zA-Z0-9.@!#$%^&*()]{6,20}$/;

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
}: PasswordStrengthFieldProps) {
  const result = useMemo(() => evaluatePasswordStrength(value), [value]);

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="password"
        autoComplete={autoComplete}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
        required
      />
      <p className="text-xs text-muted-foreground">
        6–20 characters: letters, digits, or{' '}
        <span className="font-mono">.@!#$%^&amp;*()</span>
      </p>
      {result.level !== 'empty' && (
        <div className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full transition-all ${STRENGTH_META[result.level].barClass} ${STRENGTH_META[result.level].widthClass}`}
            />
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              Strength: <strong>{STRENGTH_META[result.level].label}</strong>
            </span>
            {!result.valid && (
              <span className="text-destructive">Does not meet rule</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
