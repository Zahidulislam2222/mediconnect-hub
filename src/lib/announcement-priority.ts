/** The priorities the staff service accepts for an announcement. Tasks use a different list: Low, Medium, High, Urgent. */
export const ANNOUNCEMENT_PRIORITIES = ['Low', 'Normal', 'High', 'Critical'] as const;
export type AnnouncementPriority = typeof ANNOUNCEMENT_PRIORITIES[number];
export const DEFAULT_ANNOUNCEMENT_PRIORITY: AnnouncementPriority = 'Normal';
