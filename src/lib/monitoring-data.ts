import { z } from 'zod';
import data from '@/content/monitoring.json';
import { clinicalNumber } from './clinical-inputs';

export const monitoringSettings = z.object({
  historyPoints: z.number().int().positive(), freshnessMaxAgeMs: z.number().int().positive(),
  connectionStatus: z.object({ CONNECTED: z.string(), STALE: z.string(), DISCONNECTED: z.string(), POLLING: z.string() }),
  deviceStatus: z.object({ NORMAL: z.string(), WARNING: z.string(), CRITICAL: z.string(), UNKNOWN: z.string() }),
}).parse(data);
const deviceStatus = z.enum(['NORMAL', 'WARNING', 'CRITICAL']);
/** ISO 8601 without seconds or without the colon in the offset is completed: zod 4 refuses it, and a reading must not disappear for that. */
const deviceTime = z.string()
  .transform(value => value.replace(/(T\d{2}:\d{2})(?=Z$|[+-]\d{2}:?\d{2}$)/, '$1:00').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  .pipe(z.string().datetime({ offset: true }));
export interface MonitoringReading {
  timestamp: string;
  heartRate: number;
  temperature?: number;
  status: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'UNKNOWN';
}

export function parseMonitoringReading(value: unknown): MonitoringReading | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const heartRate = clinicalNumber(record.heartRate);
  const timestamp = deviceTime.safeParse(record.timestamp);
  if (heartRate === null || !timestamp.success) return null;
  const temperature = clinicalNumber(record.temperature);
  const status = deviceStatus.safeParse(record.status);
  return { timestamp: timestamp.data, heartRate, ...(temperature === null ? {} : { temperature }),
    status: status.success ? status.data : 'UNKNOWN' };
}

export function monitoringFreshness(readings: MonitoringReading[], now = Date.now()) {
  if (!readings.length) return 'DISCONNECTED' as const;
  const time = Math.max(...readings.map(reading => Date.parse(reading.timestamp)));
  return !Number.isFinite(time) || time > now || now - time > monitoringSettings.freshnessMaxAgeMs ? 'STALE' as const : 'CONNECTED' as const;
}
