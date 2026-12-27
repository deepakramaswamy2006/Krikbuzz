import { cva, type VariantProps } from 'class-variance-authority';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useDemoStore } from '../../store/demoStore';

export const cn = (...values: ClassValue[]) => twMerge(clsx(values));
const buttonVariants = cva('button', { variants: {
  variant: { primary: 'button-primary', secondary: 'button-secondary', ghost: 'button-ghost', ai: 'button-ai' },
  size: { normal: '', small: 'button-small' },
}, defaultVariants: { variant: 'primary', size: 'normal' } });
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;
export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <button className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'live' | 'muted' | 'ai' | 'gold' }) {
  return <span className={`badge badge-${tone}`}>{tone === 'live' && <i className="live-dot" />}{children}</span>;
}
export function SectionHeading({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: ReactNode }) {
  return <div className="section-heading"><div>{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h2>{title}</h2></div>{action}</div>;
}
export function Avatar({ initials, tone = 'mint' }: { initials: string; tone?: string }) {
  return <span className={`avatar avatar-${tone}`} aria-hidden="true">{initials}</span>;
}
export function Modal({ trigger, title, description, children, open, onOpenChange }: { trigger: ReactNode; title: string; description: string; children: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [localOpen, setLocalOpen] = useState(false);
  return <Dialog.Root open={open ?? localOpen} onOpenChange={onOpenChange ?? setLocalOpen}><Dialog.Trigger asChild>{trigger}</Dialog.Trigger><Dialog.Portal>
    <Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="dialog-content">
      <Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description>
      {children}<Dialog.Close className="dialog-close" aria-label="Close dialog"><X size={20} /></Dialog.Close>
    </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
export function Toast() {
  const toast = useDemoStore(s => s.toast);
  return <div className="toast-region" role="status" aria-live="polite"><AnimatePresence>
    {toast && <motion.div className="toast" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>{toast}</motion.div>}
  </AnimatePresence></div>;
}
export function EmptyState({ children }: { children: ReactNode }) { return <div className="empty-state">{children}</div>; }
