import React from 'react';
import { AlertCircle, Inbox, Loader2, X } from 'lucide-react';
import { ORDER_STATUS_LABELS, ORDER_TYPE_LABELS } from '../../lib/format';

export function Card({
  children,
  className = '',
  elevated = false,
  onClick,
}: {
  children: React.ReactNode;
  className?: string;
  elevated?: boolean;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`${elevated ? 'bg-[#2D2D2D]' : 'bg-[#242424]'} border border-[#383838] rounded-xl shadow-sm ${
        onClick ? 'cursor-pointer hover:border-[#F4A261]/50 transition-colors' : ''
      } ${className}`}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-5">
      <div>
        <h1 className="text-lg sm:text-xl font-semibold text-white tracking-tight">{title}</h1>
        {subtitle && <p className="text-xs sm:text-sm text-[#A3A3A3] mt-0.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  subtext,
  tone = 'default',
  accent,
  icon: Icon,
  onClick,
}: {
  label: string;
  value: string | number;
  subtext?: string;
  tone?: 'default' | 'accent' | 'success' | 'warning' | 'danger';
  accent?: string;
  icon?: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
}) {
  const effectiveTone =
    tone !== 'default'
      ? tone
      : accent === '#22C55E'
      ? 'success'
      : accent === '#F4A261'
      ? 'accent'
      : accent === '#F59E0B'
      ? 'warning'
      : accent === '#EF4444'
      ? 'danger'
      : 'default';

  const toneBorder =
    effectiveTone === 'accent'
      ? 'border-[#F4A261]/40'
      : effectiveTone === 'success'
      ? 'border-[#22C55E]/35'
      : effectiveTone === 'warning'
      ? 'border-[#F59E0B]/35'
      : effectiveTone === 'danger'
      ? 'border-[#EF4444]/40'
      : 'border-[#383838]';

  const valueColor =
    effectiveTone === 'accent'
      ? 'text-[#F4A261]'
      : effectiveTone === 'success'
      ? 'text-[#22C55E]'
      : effectiveTone === 'warning'
      ? 'text-[#F59E0B]'
      : effectiveTone === 'danger'
      ? 'text-[#EF4444]'
      : 'text-white';

  return (
    <div
      onClick={onClick}
      className={`bg-[#242424] border ${toneBorder} rounded-xl p-3.5 flex flex-col justify-between gap-1.5 ${
        onClick ? 'cursor-pointer hover:bg-[#2D2D2D] transition-colors' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-[#A3A3A3] truncate">{label}</span>
        {Icon && <Icon className={`w-4 h-4 shrink-0 ${valueColor}`} />}
      </div>
      <div className={`text-lg sm:text-xl font-semibold tabular-nums truncate ${valueColor}`}>{value}</div>
      {subtext && <div className="text-[11px] text-[#A3A3A3] truncate">{subtext}</div>}
    </div>
  );
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  className = '',
  disabled,
  loading,
  type = 'button',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}) {
  const styles = {
    primary: 'bg-[#F4A261] hover:bg-[#e8914d] text-[#111111] font-semibold border border-transparent',
    secondary: 'bg-[#2D2D2D] hover:bg-[#383838] text-white border border-[#383838]',
    ghost: 'bg-transparent hover:bg-[#2D2D2D] text-[#A3A3A3] hover:text-white border border-transparent',
    danger: 'bg-[#EF4444]/15 hover:bg-[#EF4444]/25 text-[#EF4444] border border-[#EF4444]/40',
    success: 'bg-[#22C55E]/15 hover:bg-[#22C55E]/25 text-[#22C55E] border border-[#22C55E]/40',
  }[variant];

  const sizes = {
    sm: 'px-2.5 py-1.5 text-xs rounded-lg',
    md: 'px-3.5 py-2 text-sm rounded-lg',
    lg: 'px-4 py-2.5 text-sm rounded-xl',
  }[size];

  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${styles} ${sizes} ${className}`}
      {...props}
    >
      {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function Input({
  label,
  error,
  className = '',
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) {
  return (
    <label className="block space-y-1">
      {label && <span className="block text-xs font-medium text-[#A3A3A3]">{label}</span>}
      <input
        className={`w-full bg-[#171717] border ${
          error ? 'border-[#EF4444]' : 'border-[#383838] focus:border-[#F4A261]'
        } rounded-lg px-3 py-2 text-sm text-white placeholder:text-[#666666] outline-none transition-colors ${className}`}
        {...props}
      />
      {error && <span className="block text-xs text-[#EF4444]">{error}</span>}
    </label>
  );
}

export function Select({
  label,
  error,
  children,
  className = '',
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string; error?: string }) {
  return (
    <label className="block space-y-1">
      {label && <span className="block text-xs font-medium text-[#A3A3A3]">{label}</span>}
      <select
        className={`w-full bg-[#171717] border ${
          error ? 'border-[#EF4444]' : 'border-[#383838] focus:border-[#F4A261]'
        } rounded-lg px-3 py-2 text-sm text-white outline-none transition-colors ${className}`}
        {...props}
      >
        {children}
      </select>
      {error && <span className="block text-xs text-[#EF4444]">{error}</span>}
    </label>
  );
}

export function Textarea({
  label,
  error,
  className = '',
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; error?: string }) {
  return (
    <label className="block space-y-1">
      {label && <span className="block text-xs font-medium text-[#A3A3A3]">{label}</span>}
      <textarea
        className={`w-full bg-[#171717] border ${
          error ? 'border-[#EF4444]' : 'border-[#383838] focus:border-[#F4A261]'
        } rounded-lg px-3 py-2 text-sm text-white placeholder:text-[#666666] outline-none transition-colors ${className}`}
        {...props}
      />
      {error && <span className="block text-xs text-[#EF4444]">{error}</span>}
    </label>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
}) {
  const styles = {
    neutral: 'bg-[#2D2D2D] text-[#A3A3A3] border-[#383838]',
    accent: 'bg-[#F4A261]/15 text-[#F4A261] border-[#F4A261]/30',
    success: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/30',
    warning: 'bg-[#F59E0B]/15 text-[#F59E0B] border-[#F59E0B]/30',
    danger: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/30',
    info: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
  }[tone];

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded-md border ${styles} ${className}`}>
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'DELIVERED' || status === 'COMPLETED' || status === 'PRESENT' || status === 'GOOD'
      ? 'success'
      : status === 'CANCELLED' || status === 'ABSENT' || status === 'BLOCKED' || status === 'DAMAGED' || status === 'LOST' || status === 'IN_REPAIR'
      ? 'danger'
      : status === 'IN_PROGRESS' || status === 'READY' || status === 'CONFIRMED' || status === 'HALF_DAY' || status === 'NEEDS_MAINTENANCE'
      ? 'warning'
      : status === 'NEW' || status === 'ASSIGNED' || status === 'MATERIAL_PENDING'
      ? 'accent'
      : 'neutral';
  return <Badge tone={tone}>{ORDER_STATUS_LABELS[status] || status.replace(/_/g, ' ')}</Badge>;
}

export function OrderTypeBadge({ orderType, type }: { orderType?: string; type?: string }) {
  const val = orderType || type || 'CUSTOM';
  const tone =
    val === 'YOUTUBE_LIVE'
      ? 'danger'
      : val === 'EVENT_PRODUCTION'
      ? 'accent'
      : val === 'SERVICE'
      ? 'info'
      : 'neutral';
  return <Badge tone={tone}>{ORDER_TYPE_LABELS[val] || val}</Badge>;
}

export function DemoBadge({ isDemo, show }: { isDemo?: number | boolean; show?: boolean }) {
  if (!isDemo && !show) return null;
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/30">
      DEMO
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'max-w-lg',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs p-0 sm:p-4">
      <div
        className={`w-full ${maxWidth} bg-[#242424] border border-[#383838] rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[90vh] flex flex-col`}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-[#383838]">
          <div>
            <h3 className="text-base font-semibold text-white">{title}</h3>
            {subtitle && <p className="text-xs text-[#A3A3A3] mt-0.5">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-[#A3A3A3] hover:text-white hover:bg-[#2D2D2D]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 overflow-y-auto flex-1">{children}</div>
      </div>
    </div>
  );
}

export function LoadingState({ message = 'Loading live workspace data...', label }: { message?: string; label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center">
      <Loader2 className="w-7 h-7 animate-spin text-[#F4A261] mb-2.5" />
      <p className="text-sm text-[#A3A3A3]">{label || message}</p>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-[#242424] border border-[#EF4444]/40 rounded-xl p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-white">Failed to load data</p>
          <p className="text-xs text-[#A3A3A3] mt-0.5">{message}</p>
        </div>
      </div>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="bg-[#242424] border border-dashed border-[#383838] rounded-xl py-10 px-4 text-center flex flex-col items-center">
      <div className="w-10 h-10 rounded-full bg-[#2D2D2D] flex items-center justify-center mb-3">
        <Icon className="w-5 h-5 text-[#A3A3A3]" />
      </div>
      <p className="text-sm font-medium text-white">{title}</p>
      {description && <p className="text-xs text-[#A3A3A3] mt-1 max-w-md">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
