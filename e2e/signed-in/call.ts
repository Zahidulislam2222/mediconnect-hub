import type { Page } from '@playwright/test';
import { person } from './data';
import type { SessionOptions } from './session';
import controls from '../../src/content/control-labels.json' with { type: 'json' };

/** A video visit that never reaches a meeting service: the page, its camera and its chat run, the other side stays away. */
const host = 'https://call.example.test';
const meeting = { Meeting: { MeetingId: 'test-meeting', MediaRegion: 'us-east-1', MediaPlacement: { AudioHostUrl: 'call.example.test', AudioFallbackUrl: `${host}/a`, SignalingUrl: 'wss://call.example.test/control', TurnControlUrl: `${host}/turn` } },
  Attendee: { AttendeeId: 'test-attendee', ExternalUserId: 'test-user', JoinToken: 'synthetic' } };
const lines = Array.from({ length: 50 }, (_, i) => ({ messageId: `m${i}`, senderId: i % 2 ? person.patient.id : person.doctor.id, text: `Synthetic line ${i}`, timestamp: new Date(Date.now() - (50 - i) * 60_000).toISOString() }));
export const lastLine = 'Synthetic line 49';
export const callPath = '/consultation?appointmentId=visit';
export const callReply: SessionOptions['reply'] = ({ path, query, method }) => {
  if (path.endsWith('/video/session')) return { body: method === 'DELETE' ? {} : meeting };
  if (path.endsWith('/chat/history')) return { body: query.has('since') ? { messages: [], checkedAt: new Date().toISOString() } : lines };
  if (path.endsWith('/appointments')) return { body: { existingBookings: [{ appointmentId: 'visit', patientId: person.patient.id, doctorId: person.doctor.id, status: 'CONFIRMED', timeSlot: new Date().toISOString() }] } };
  return undefined;
};
/** Keeps every camera and microphone track the page asks for, to see afterwards which are really off. Before the page opens. */
export const watchDevices = (page: Page) => page.addInitScript(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); const tracks: MediaStreamTrack[] = [];
  Object.assign(window, { testTracks: tracks });
  navigator.mediaDevices.getUserMedia = async constraints => { const stream = await real(constraints); tracks.push(...stream.getTracks()); return stream; };
});
export const running = (page: Page, kind: 'video' | 'audio') => page.evaluate(k => (window as unknown as { testTracks: MediaStreamTrack[] }).testTracks
  .filter(track => track.kind === k && track.readyState === 'live').length, kind);
export async function joinCall(page: Page) {
  await page.getByRole('button', { name: /join/i }).click();
  await page.getByRole('button', { name: controls.leaveCall }).waitFor();
}
