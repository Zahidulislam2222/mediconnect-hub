// Regressions for the 2026-12-04 axe-core WCAG 2.2 AA scan of the public pages (memory/a11y-20261204):
// muted text contrast, the unnamed assistant launcher and phone navigation toggle, unlabeled admin sign-in fields
// and tab triggers that pointed aria-controls at panels that are never rendered.
import type * as ReactRouterDomModule from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mocks = vi.hoisted(() => ({ currentUser: vi.fn(), navigate: vi.fn(), toast: vi.fn() }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal<typeof ReactRouterDomModule>(), useNavigate: () => mocks.navigate, useLocation: () => ({ state: null }) }));
vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn(), getConfig: () => ({}) } }));
vi.mock('aws-amplify/auth', () => ({ getCurrentUser: mocks.currentUser, fetchAuthSession: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), confirmSignIn: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/lib/chatbot', () => ({ chatbotApi: { sendMessage: vi.fn() } }));
vi.mock('@/lib/secure-storage', () => ({ SESSION_CLEARED_EVENT: 'test-session-cleared', getUser: () => null, setUser: vi.fn(), markAuthenticated: vi.fn(), clearAllSensitive: vi.fn() }));
vi.mock('@/config/env', () => ({ publicEnv: (name: string) => `test-${name.toLowerCase()}`, isStaticShowcaseBuild: false, optionalCmsUrl: () => undefined, signUpSetting: () => 'open' }));

import { MemoryRouter } from 'react-router-dom';
import { ChatWidget } from '@/components/chat/ChatWidget';
import { LoginCard } from '@/components/auth/LoginCard';
import AdminStaffAuth from '@/pages/AdminStaffAuth';
import { PublicHeader } from '@/components/PublicHeader';

/** Reads an HSL triplet token from the light-theme :root block of src/index.css. */
function lightToken(name: string): [number, number, number] {
  const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');
  const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
  const match = root.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
  if (!match) throw new Error(`token --${name} missing`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
function luminance([h, s, l]: [number, number, number]): number {
  const sat = s / 100, light = l / 100, a = sat * Math.min(light, 1 - light);
  const f = (n: number) => { const k = (n + h / 30) % 12; return light - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1))); };
  const [r, g, b] = [f(0), f(8), f(4)].map(v => Math.round(v * 255) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('public page accessibility regressions', () => {
  beforeEach(() => { cleanup(); vi.clearAllMocks(); mocks.currentUser.mockRejectedValue(new Error('test no session')); });

  it.each(['background', 'card', 'muted'])('muted text meets WCAG AA 4.5:1 on the %s surface', surface => {
    expect(contrast(lightToken('muted-foreground'), lightToken(surface))).toBeGreaterThanOrEqual(4.5);
  });

  it('the floating assistant launcher has an accessible name', () => {
    render(<MemoryRouter><ChatWidget /></MemoryRouter>);
    expect(screen.getByRole('button', { name: /AI assistant/i })).toBeInTheDocument();
  });

  it('segmented region and role tabs do not reference panels that are never rendered', () => {
    const noop = () => {};
    render(<LoginCard userType="patient" setUserType={noop} selectedRegion="US" setSelectedRegion={noop} email="" setEmail={noop}
      password="" setPassword={noop} loading={false} handleLogin={noop} setAuthStep={noop} />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['US', 'EU', 'Patient', 'Doctor']);
    for (const tab of tabs) expect(tab).not.toHaveAttribute('aria-controls');
  });

  it('admin and staff sign-in fields are labelled', async () => {
    render(<AdminStaffAuth />);
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password'));
    expect(screen.getByLabelText('Email Address')).toHaveAttribute('type', 'email');
  });

  it('the phone navigation toggle is named and reports its state', () => {
    render(<PublicHeader />);
    const toggle = screen.getByRole('button', { name: 'Open navigation' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Close navigation' })).toHaveAttribute('aria-expanded', 'true');
  });
});
