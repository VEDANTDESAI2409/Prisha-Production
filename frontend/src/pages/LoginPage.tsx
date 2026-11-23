import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button, Card, Input } from '../components/ui/Primitives';

export function LoginPage() {
  const { businessName, tagline, logoDataUrl, refreshStatus } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post('/api/auth/login', { identifier, password });
      await refreshStatus();
      showToast('Signed in successfully', 'success');
      navigate('/');
    } catch (err: any) {
      setError(err.message || 'Sign in failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#171717] flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center space-y-1.5">
          {logoDataUrl ? (
            <img src={logoDataUrl} alt="Logo" className="w-12 h-12 rounded-xl mx-auto object-cover border border-[#383838]" />
          ) : (
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-[#F4A261] text-[#111111] font-bold text-xl">
              P
            </div>
          )}
          <h1 className="text-2xl font-bold text-white tracking-tight">{businessName}</h1>
          <p className="text-xs text-[#A3A3A3]">{tagline}</p>
        </div>

        <Card className="p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-[#383838]">
            <Lock className="w-4 h-4 text-[#F4A261]" />
            <h2 className="text-sm font-semibold text-white">Authorized Administrator Sign In</h2>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <Input
              label="Email or Username"
              placeholder="Enter admin email or username"
              value={identifier}
              onChange={e => setIdentifier(e.target.value)}
              autoComplete="username"
              required
            />
            <Input
              label="Password"
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
            <div className="flex items-center justify-end">
              <Link to="/forgot-password" className="text-xs text-[#F4A261] hover:underline">
                Forgot password?
              </Link>
            </div>
            <Button type="submit" loading={loading} className="w-full" size="lg">
              Sign In
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
