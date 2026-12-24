// React Router 7 keeps the old page on screen until the next one is ready. A page with patient data has to go at once.
import { lazy, Suspense } from 'react';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { expect, it } from 'vitest';

it('every router of the application switches off delayed page changes', () => {
  const files = ['App.tsx', ...readdirSync('src').filter(name => name.endsWith('-main.tsx'))].map(name => path.join('src', name));
  const routers = files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/<(?:BrowserRouter|HashRouter|Router)\b[^>]*>/g)].map(match => match[0]));
  expect(routers.length).toBeGreaterThanOrEqual(5);
  for (const router of routers) expect(router).toContain('useTransitions={false}');
});

it('the page that was left is gone while the next one still loads', () => {
  const Next = lazy(() => new Promise<never>(() => undefined));
  const Records = () => { const navigate = useNavigate(); return <button onClick={() => navigate('/next')}>Patient record</button>; };
  render(<MemoryRouter useTransitions={false}><Suspense fallback="Loading"><Routes>
    <Route path="/" element={<Records />} /><Route path="/next" element={<Next />} />
  </Routes></Suspense></MemoryRouter>);
  act(() => { screen.getByRole('button').click(); });
  expect(screen.queryByRole('button', { name: 'Patient record' })?.checkVisibility?.() ?? false).toBe(false);
  expect(screen.getByText('Loading')).toBeTruthy();
});
