/** For the console: only the kind of an error. Its text or fields can hold personal data or addresses of the services. */
export const errorName = (error: unknown): string => error instanceof Error ? error.name : typeof error;
