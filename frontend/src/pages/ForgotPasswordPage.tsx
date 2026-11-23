import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { KeyRound, Mail, ArrowLeft } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button, Card, Input } from '../components/ui/Primitives';

export function ForgotPasswordPage() {
  const { smtpConfigured } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [mode, setMode] = useState<'recovery_key' | 'email'>('recovery_key');
  const [identifier, setIdentifier] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setLoading(true);
    try {
      if (mode === 'email') {
        const res = await api.post('/api/auth/forgot-password', { identifier, method: 'email' });
        setInfo(res.message);
        setStep('reset');
      } else {
        const res = await api.post('/api/auth/forgot-password', {
          identifier,
          method: 'recovery_key',
          recoveryKey,
        });
        setResetToken(res.resetToken);
        setStep('reset');
      }
    } catch (err: any) {
      setError(err.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await api.post('/api/auth/reset-password', {
        resetToken: resetToken || undefined,
        identifier: identifier || undefined,
        recoveryKey: recoveryKey || undefined,
        newPassword,
      });
      showToast('Password reset successfully. Please sign in.', 'success');
      navigate('/login');
    } catch (err: any) {
      setError(err.message || 'Reset failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#171717] flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <Link to="/login" className="inline-flex items-center gap-1.5 text-xs text-[#A3A3A3] hover:text-white">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
        </Link>

        <Card className="p-5 sm:p-6 space-y-4">
          <div>
            <h1 className="text-base font-semibold text-white">Reset Administrator Password</h1>
            <p className="text-xs text-[#A3A3A3] mt-0.5">
              Verify ownership with your Master Recovery Key{smtpConfigured ? ' or email reset code' : ''}.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMode('recovery_key')}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium border ${
                mode === 'recovery_key'
                  ? 'bg-[#F4A261]/15 border-[#F4A261]/40 text-[#F4A261]'
                  : 'bg-[#171717] border-[#383838] text-[#A3A3A3]'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" /> Recovery Key
            </button>
            <button
              type="button"
              onClick={() => setMode('email')}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium border ${
                mode === 'email'
                  ? 'bg-[#F4A261]/15 border-[#F4A261]/40 text-[#F4A261]'
                  : 'bg-[#171717] border-[#383838] text-[#A3A3A3]'
              }`}
            >
              <Mail className="w-3.5 h-3.5" /> Email Reset
            </button>
          </div>

          {mode === 'email' && !smtpConfigured && (
            <div className="p-3 rounded-lg bg-[#F59E0B]/15 border border-[#F59E0B]/35 text-xs text-[#F59E0B]">
              SMTP email credentials are not configured on this server. Please use your Master Recovery Key instead, or configure SMTP_* variables in .env.
            </div>
          )}

          {error && <div className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444]">{error}</div>}
          {info && <div className="p-3 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/40 text-xs text-[#22C55E]">{info}</div>}

          {step === 'request' ? (
            <form onSubmit={handleRequest} className="space-y-3">
              <Input
                label="Admin Email or Username"
                value={identifier}
                onChange={e => setIdentifier(e.target.value)}
                required
              />
              {mode === 'recovery_key' && (
                <Input
                  label="Master Recovery Key"
                  placeholder="PRISHA-XXXXXX-XXXXXX-XXXXXX"
                  value={recoveryKey}
                  onChange={e => setRecoveryKey(e.target.value)}
                  required
                />
              )}
              <Button type="submit" loading={loading} className="w-full" disabled={mode === 'email' && !smtpConfigured}>
                Verify & Continue
              </Button>
            </form>
          ) : (
            <form onSubmit={handleReset} className="space-y-3">
              {mode === 'email' && (
                <Input
                  label="Email Reset Code"
                  value={resetToken}
                  onChange={e => setResetToken(e.target.value)}
                  required
                />
              )}
              <Input
                label="New Password (min 8 chars)"
                type="password"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                required
              />
              <Input
                label="Confirm New Password"
                type="password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                required
              />
              <Button type="submit" loading={loading} className="w-full">
                Update Password
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
