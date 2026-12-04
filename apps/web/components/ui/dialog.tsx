'use client';

// Local shadcn-style composition over Radix Dialog; focus, Escape and aria behavior stay in Radix.
import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
export function WalletDialog({
  open,
  onOpenChange,
  title,
  description,
  close,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description: string;
  close: string;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="terminal-dialog-overlay" />
        <Dialog.Content className="terminal-dialog-content">
          <div className="terminal-panel-head">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close aria-label={close}>×</Dialog.Close>
          </div>
          <Dialog.Description>{description}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
