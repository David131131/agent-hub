import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}) {
  const base =
    'app-no-drag inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-strong';

  const sizes: Record<Size, string> = {
    sm: 'h-7 px-2.5 text-[12px]',
    md: 'h-8.5 px-3.5 text-[13px]',
  };

  const variants: Record<Variant, string> = {
    primary: 'bg-accent text-accent-ink hover:opacity-90',
    secondary: 'bg-surface text-ink border border-line hover:bg-hover',
    ghost: 'text-ink-secondary hover:text-ink hover:bg-hover',
    danger: 'text-err bg-err-soft hover:opacity-85 border border-transparent',
  };

  return (
    <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props}>
      {children}
    </button>
  );
}
