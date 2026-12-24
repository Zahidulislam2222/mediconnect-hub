// The shared signed-in frame: every control works, has a name, and nothing invented is shown.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import copy from '@/content/signed-in-layout.json';

type Role = 'patient' | 'doctor' | 'admin' | 'staff';
function open(userRole: Role = 'patient', onLogout = vi.fn()) {
  render(<MemoryRouter><DashboardLayout title="Test title" userRole={userRole} userName="Test Person" userAvatar="" onLogout={onLogout}><p>Page</p></DashboardLayout></MemoryRouter>);
  return onLogout;
}
afterEach(cleanup);

describe('signed-in layout', () => {
  it.each([['patient', '/patient/messages'], ['doctor', '/doctor/messages']] as const)('links a %s to the own messages', (role, href) => {
    open(role);
    expect(within(screen.getByRole('banner')).getByRole('link', { name: copy.messages })).toHaveAttribute('href', href);
  });
  it.each(['admin', 'staff'] as const)('offers a %s no messages, which that role does not have', role => {
    open(role);
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: copy.messages })).toBeNull();
  });
  it('shows no invented notifications or counters', () => {
    open();
    expect(within(screen.getByRole('banner')).queryByText(/^\d+$/)).toBeNull();
    expect(screen.queryByText(/notification/i)).toBeNull();
  });
  it('names every button', () => {
    open();
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });
  it('logs out from the side menu, also when it is collapsed', () => {
    const onLogout = open();
    fireEvent.click(screen.getByRole('button', { name: copy.collapse }));
    fireEvent.click(screen.getByRole('button', { name: copy.logOut }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });
  it('keeps the names of the links when the side menu is collapsed', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: copy.collapse }));
    expect(within(screen.getByRole('navigation', { name: copy.mainNavigation })).getByRole('link', { name: 'Billing' })).toBeInTheDocument();
  });
  it('opens the phone menu as a dialog, closes it on Escape and returns focus', async () => {
    open();
    const opener = screen.getByRole('button', { name: copy.openMenu });
    opener.focus();
    fireEvent.click(opener);
    const menu = await screen.findByRole('dialog', { name: copy.menuTitle });
    expect(within(menu).getByRole('link', { name: 'Billing' })).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });
  it('lets keyboard users skip the menu', () => {
    open();
    const target = screen.getByRole('link', { name: copy.skipToContent }).getAttribute('href')!;
    expect(document.querySelector(target)).toBe(screen.getByRole('main'));
  });
});
