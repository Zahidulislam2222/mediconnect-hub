import { Button } from '@/components/ui/button';

/** A list that could not be read: says so and offers another try, instead of looking like an empty list. */
export function ListLoadError({ message, retryLabel, busy, onRetry }: { message: string; retryLabel: string; busy: boolean; onRetry: () => void }) {
  return (
    <div role="alert" className="mb-4 flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <p>{message}</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={onRetry}>{retryLabel}</Button>
    </div>
  );
}
