import { expect, test } from './test';
import { person } from './signed-in/data';
import { openSignedIn } from './signed-in/session';

/** Live check 2026-12-24: beside the side menu, the date, the name and the buttons of a visit lay on top of each other. */
const visit = (appointmentId: string, days: number, status: string) => {
  const start = new Date(Date.now() + days * 86_400_000).toISOString();
  return { appointmentId, patientId: person.patient.id, doctorId: person.doctor.id, doctorName: 'Dr. Synthetic Longername', status, paymentStatus: 'paid', timeSlot: start, resource: { start } };
};
for (const width of [320, 600, 768, 830, 1024, 1280, 1600]) {
  test(`the parts of a visit never overlap at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openSignedIn(page, { role: 'patient', reply: ({ method, path }) => method === 'GET' && path.endsWith('/appointments')
      ? { body: { existingBookings: [visit('soon', 3, 'CONFIRMED'), visit('old', -3, 'IN_PROGRESS')] } } : undefined });
    await page.goto('/appointments');
    for (const list of ['Upcoming', 'Past History']) {
      await page.getByRole('tab', { name: list }).click();
      const receipt = page.getByRole('button', { name: 'Receipt' });
      await expect(receipt.first()).toBeVisible();
      const problems = await receipt.evaluateAll(buttons => buttons.flatMap(button => {
        const card = button.closest('.rounded-2xl')!;
        const parts = [...card.querySelectorAll('button, h3, .truncate, [class*="min-w-[50px]"], [class*="min-w-[46px]"]')].filter(e => (e as HTMLElement).offsetParent)
          .map(e => ({ text: e.textContent!.trim(), box: e.getBoundingClientRect(), e }));
        const outer = card.getBoundingClientRect(); const found: string[] = [];
        for (const a of parts) {
          if (a.box.left < outer.left - 1 || a.box.right > outer.right + 1) found.push(`${a.text} leaves the card`);
          if (a.box.width < 20) found.push(`${a.text} has no room`);
          for (const b of parts) if (a !== b && !a.e.contains(b.e) && !b.e.contains(a.e)
            && Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1) found.push(`${a.text} over ${b.text}`);
        }
        return found;
      }));
      expect(problems, list).toEqual([]);
    }
    await expect(page.getByText('In progress')).toBeVisible();
  });
}
