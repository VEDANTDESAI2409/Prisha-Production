import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Copy, Download, ArrowRight, CheckCircle2, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button, Card, Input } from '../components/ui/Primitives';

export function SetupPage() {
  const { refreshStatus } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [businessName, setBusinessName] = useState('Prisha Production');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loadDemoData, setLoadDemoData] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post('/api/auth/setup', {
        businessName,
        name,
        username,
        email,
        password,
        loadDemoData,
      });
      setRecoveryKey(res.recoveryKey);
      showToast('Owner account initialized securely', 'success');
    } catch (err: any) {
      setError(err.message || 'Failed to initialize owner account');
    } finally {
      setSubmitting(false);
    }
  };

  const downloadRecoveryCard = () => {
    const content = [
      'PRISHA PRODUCTION — MASTER RECOVERY KEY',
      '=======================================',
      `Business: ${businessName}`,
      `Admin Username: ${username}`,
      `Admin Email: ${email}`,
      `Master Recovery Key: ${recoveryKey}`,
      '',
      'Keep this key stored safely offline. It is shown only once and allows emergency password recovery if SMTP email is not configured.',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'prisha-production-recovery-key.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const enterWorkspace = async () => {
    await refreshStatus();
    navigate('/');
  };

  return (
    <div className="min-h-screen bg-[#171717] flex items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-5">
        <div className="text-center space-y-1.5">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-[#F4A261] text-[#111111] font-bold text-xl mb-1">
            P
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Prisha Production</h1>
          <p className="text-xs text-[#A3A3A3]">One Business. One Account. Every Device.</p>
        </div>

        {!recoveryKey ? (
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 pb-3 border-b border-[#383838]">
              <ShieldCheck className="w-5 h-5 text-[#F4A261] shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-semibold text-white">Initial Owner Setup</h2>
                <p className="text-xs text-[#A3A3A3] mt-0.5">
                  Configure your single authorized administrator account. Public customer registration is permanently disabled.
                </p>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444]">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <Input
                label="Business Name"
                value={businessName}
                onChange={e => setBusinessName(e.target.value)}
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Owner Full Name"
                  placeholder="e.g. Prisha Patel"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  required
                />
                <Input
                  label="Username"
                  placeholder="e.g. owner"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  required
                />
              </div>
              <Input
                label="Admin Email"
                type="email"
                placeholder="owner@prishaproduction.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Password (min 8 chars)"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                />
                <Input
                  label="Confirm Password"
                  type="password"
                  placeholder="••••••••"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  required
                />
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#171717] border border-[#383838] cursor-pointer">
                <input
                  type="checkbox"
                  checked={loadDemoData}
                  onChange={e => setLoadDemoData(e.target.checked)}
                  className="mt-0.5 accent-[#F4A261]"
                />
                <div className="text-xs">
                  <div className="text-white font-medium flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#F4A261]" />
                    Include clearly-labeled [DEMO] preview workspace records
                  </div>
                  <div className="text-[#A3A3A3] mt-0.5">
                    Populates sample YouTube Live orders, Event bookings, Karigars, Inventory & Payments badged as DEMO — safely removable with one click in Settings.
                  </div>
                </div>
              </label>

              <Button type="submit" loading={submitting} className="w-full" size="lg">
                Create Owner Account & Enter Platform
              </Button>
            </form>
          </Card>
        ) : (
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-[#22C55E]">
              <CheckCircle2 className="w-5 h-5" />
              <h2 className="text-base font-semibold text-white">Save Your Master Recovery Key</h2>
            </div>
            <p className="text-xs text-[#A3A3A3] leading-relaxed">
              This recovery key is displayed <strong className="text-white">only once</strong> and hashed securely in the database. Save it now to recover access if you ever forget your password.
            </p>
            <div className="p-3.5 rounded-lg bg-[#171717] border border-[#F4A261]/40 text-center">
              <div className="text-[11px] uppercase tracking-wider text-[#A3A3A3] mb-1">Master Recovery Key</div>
              <div className="font-mono text-base sm:text-lg font-bold text-[#F4A261] tracking-wider select-all">
                {recoveryKey}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => {
                  navigator.clipboard.writeText(recoveryKey);
                  showToast('Recovery key copied', 'success');
                }}
              >
                <Copy className="w-4 h-4" />
                Copy Key
              </Button>
              <Button variant="secondary" className="flex-1" onClick={downloadRecoveryCard}>
                <Download className="w-4 h-4" />
                Download .txt
              </Button>
            </div>
            <Button onClick={enterWorkspace} className="w-full" size="lg">
              Continue to Prisha Production
              <ArrowRight className="w-4 h-4" />
            </Button>
          </Card>
        )}
      </div>
    </div>
  );
}
