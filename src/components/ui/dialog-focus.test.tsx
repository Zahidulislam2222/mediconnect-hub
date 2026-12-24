// Dialogs in this app are opened from page state, not by a Radix trigger: closing one must still give the focus back.
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

function Plain() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>Open</button><Dialog open={open} onOpenChange={setOpen}>
    <DialogContent><DialogTitle>Title</DialogTitle><DialogDescription>Text</DialogDescription></DialogContent></Dialog></>;
}
function Alert() {
  const [open, setOpen] = useState(false);
  return <><button onClick={() => setOpen(true)}>Open</button><AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogContent><AlertDialogTitle>Title</AlertDialogTitle><AlertDialogDescription>Text</AlertDialogDescription><AlertDialogCancel>No</AlertDialogCancel></AlertDialogContent></AlertDialog></>;
}
afterEach(cleanup);

describe('focus after closing', () => {
  it.each([['dialog', Plain], ['alertdialog', Alert]] as const)('returns to the control that opened the %s', async (role, Example) => {
    render(<Example />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const popup = await screen.findByRole(role);
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(popup, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole(role)).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
