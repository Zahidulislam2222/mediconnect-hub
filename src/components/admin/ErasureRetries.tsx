import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { erasureContent as copy, isNothingToRetry, loadIncompleteErasures, retryErasure, type IncompleteErasure } from '@/lib/erasure-retry';

/** Doctor erasures whose steps failed. The doctor's sign-in is gone by then, so an administrator runs them again. */
export function ErasureRetries({ onAuthError }: { onAuthError: (error: unknown) => boolean }) {
  const { toast } = useToast();
  const [list, setList] = useState<IncompleteErasure[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const mounted = useRef(true);
  const authError = useRef(onAuthError);
  authError.current = onAuthError;

  const load = useCallback(async (): Promise<IncompleteErasure[] | null> => {
    setFailed(false);
    try {
      const answer = await loadIncompleteErasures();
      if (mounted.current) setList(answer);
      return answer;
    } catch (error) {
      if (mounted.current && !authError.current(error)) { setList(null); setFailed(true); }
      return null;
    }
  }, []);
  useEffect(() => { mounted.current = true; void load(); return () => { mounted.current = false; }; }, [load]);

  const run = async (doctorId: string) => {
    if (running) return;
    setRunning(doctorId);
    const say = (title: string, description: string, bad = false) => toast({ ...(bad && { variant: 'destructive' as const }), title, description: description.replace('{id}', doctorId) });
    try {
      await retryErasure(doctorId);
      const left = await load();
      // Only the fresh list proves the result.
      if (!left) say(copy.failedTitle, copy.failedDescription, true);
      else if (left.some(item => item.doctorId === doctorId)) say(copy.stillFailingTitle, copy.stillFailingDescription, true);
      else say(copy.finishedTitle, copy.finishedDescription);
    } catch (error) {
      if (authError.current(error)) return;
      if (isNothingToRetry(error)) say(copy.title, copy.nothingToRetry);
      else say(copy.failedTitle, copy.failedDescription, true);
      await load();
    } finally { if (mounted.current) setRunning(null); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>{copy.title}</CardTitle><CardDescription>{copy.description}</CardDescription></CardHeader>
      <CardContent>
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <p>{copy.loadFailed}</p><Button size="sm" variant="outline" onClick={() => void load()}>{copy.tryAgain}</Button>
          </div>
        ) : !list ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.loading}</p>
        ) : list.length === 0 ? <p className="text-sm text-muted-foreground">{copy.empty}</p> : (
          <ul className="space-y-3">{list.map(({ doctorId, steps, startedAt }) => (
            <li key={doctorId} className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3 text-sm">
              <div className="min-w-0 space-y-1">
                <p className="break-all"><span className="text-muted-foreground">{copy.doctorId}:</span> {doctorId}</p>
                <p><span className="text-muted-foreground">{copy.startedAt}:</span> {startedAt ? new Date(startedAt).toLocaleString() : copy.unknownTime}</p>
                <p className="text-muted-foreground">{copy.steps}:</p>
                <ul className="list-disc pl-5">{steps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ul>
              </div>
              <Button size="sm" variant="outline" disabled={running !== null} aria-label={running === doctorId ? undefined : copy.retryDoctor.replace('{id}', doctorId)} onClick={() => setChosen(doctorId)}>
                {running === doctorId ? copy.running : copy.retry}</Button>
            </li>
          ))}</ul>
        )}
      </CardContent>
      <AlertDialog open={chosen !== null} onOpenChange={open => { if (!open) setChosen(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>{copy.confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">{copy.confirmDescription.replace('{id}', chosen ?? '')}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (chosen) void run(chosen); }}>{copy.retry}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
