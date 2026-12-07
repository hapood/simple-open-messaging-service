import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { adminSetInitialPassword } from '@/api/auth';
import { useAuth } from '@/auth/auth-context';
import {
  ADMIN_PASSWORD_REGEX,
  PasswordStrengthField,
} from '@/components/password-strength-field';
import { ApiError } from '@/lib/api-error';
import { CODE } from '@/lib/constants';
import { formatApiError } from '@/lib/format-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

export function SetPasswordPage() {
  const { t } = useTranslation();
  const {
    isAuthenticated,
    isChecking,
    mustChangePassword,
    completeInitialPasswordChange,
    logout,
  } = useAuth();
  const navigate = useNavigate();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (isChecking) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!mustChangePassword) return <Navigate to="/dashboard" replace />;

  const ruleMet = ADMIN_PASSWORD_REGEX.test(newPassword);
  const mismatch =
    confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit = ruleMet && newPassword === confirmPassword && !submitting;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ruleMet) {
      setError(t('setPassword.rule'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('setPassword.mismatch'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await adminSetInitialPassword(newPassword);
      await completeInitialPasswordChange();
      toast.success(t('setPassword.saved'));
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === CODE.VALIDATION_FAILED
          ? t('setPassword.rule')
          : formatApiError(err),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{t('setPassword.title')}</CardTitle>
          <CardDescription>{t('setPassword.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <PasswordStrengthField
              id="new-password"
              label={t('setPassword.newPassword')}
              value={newPassword}
              onChange={setNewPassword}
              disabled={submitting}
              revealed={showPassword}
              onToggleRevealed={() => setShowPassword((value) => !value)}
            />
            <div className="space-y-2">
              <Label htmlFor="confirm-password">
                {t('setPassword.confirmPassword')}
              </Label>
              <Input
                id="confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={submitting}
                required
                aria-invalid={mismatch}
              />
              {mismatch && (
                <p className="text-sm text-destructive">
                  {t('setPassword.mismatch')}
                </p>
              )}
              {ruleMet && confirmPassword.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('setPassword.needConfirm')}
                </p>
              )}
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center justify-between gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => void logout()}
                disabled={submitting}
              >
                {t('setPassword.signOut')}
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                {submitting && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {t('setPassword.submit')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
