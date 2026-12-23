import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { isRejection } from '@/lib/api';
import { decideCredentialReview, doctorLabel, loadCredentialReview, reviewContent as copy, reviewPolicy, reviewRefusal, shown,
  type CredentialReview, type ReviewDecision, type WaitingDoctor } from '@/lib/credential-review';

interface Props {
  doctor: WaitingDoctor;
  onAuthError: (error: unknown) => boolean;
  onListChanged: () => void;
  onDecided: () => void;
  /** finished: the doctor left the list, so the control that opened this dialog no longer exists. */
  onClosed: (finished: boolean) => void;
}

export function CredentialReviewDialog({ doctor, onAuthError, onListChanged, onDecided, onClosed }: Props) {
  const { toast } = useToast();
  const id = useId();
  const [review, setReview] = useState<CredentialReview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState<ReviewDecision | null>(null);
  const [open, setOpen] = useState(true);
  const finished = useRef(false);
  const request = useRef(0);
  const authError = useRef(onAuthError);
  authError.current = onAuthError;
  const { doctorId } = doctor;

  const load = useCallback(async () => {
    const own = ++request.current;
    setReview(null); setLoadFailed(false);
    try {
      const answer = await loadCredentialReview(doctorId);
      if (own === request.current) setReview(answer);
    } catch (error) {
      if (own === request.current && !authError.current(error)) setLoadFailed(true);
    }
  }, [doctorId]);
  useEffect(() => { const requests = request; void load(); return () => { requests.current++; }; }, [load]);

  const finish = () => { finished.current = true; setOpen(false); };
  const reason = note.trim();
  const noteReady = reason.length >= reviewPolicy.noteMinLength && reason.length <= reviewPolicy.noteMaxLength;
  const blocked = !review ? '' : !review.isIdentityVerified ? copy.approveBlockedIdentity : !review.diplomaViewUrl ? copy.approveBlockedDiploma : '';

  const decide = async (decision: ReviewDecision) => {
    if (!review || saving || !noteReady || (decision === 'APPROVE' && blocked)) return;
    setSaving(decision); setProblem('');
    try {
      await decideCredentialReview(doctorId, decision, reason, review.reviewVersion);
      const approved = decision === 'APPROVE';
      const description = approved ? copy.approvedDescription : copy.rejectedDescription;
      toast({ title: approved ? copy.approvedTitle : copy.rejectedTitle, description: description.replace('{name}', () => doctorLabel(doctor)) });
      onDecided(); finish();
    } catch (error) {
      if (onAuthError(error)) return;
      const refusal = reviewRefusal(error);
      if (refusal === 'NOT_WAITING_FOR_REVIEW') {
        toast({ variant: 'destructive', title: copy.dialogTitle, description: copy.errors[refusal] });
        onListChanged(); finish();
        return;
      }
      setProblem(refusal ? copy.errors[refusal]
        : !isRejection(error) ? copy.outcomeUnknown
          : error.status === 403 ? copy.notAllowed : copy.decisionFailed);
      // The decision is bound to what was shown, and an unconfirmed one may have been saved: read both again.
      if (refusal || !isRejection(error)) void load();
      if (!isRejection(error)) onListChanged();
    } finally { setSaving(null); }
  };

  const facts: [string, string][] = review ? [
    [copy.name, shown(review.name)], [copy.email, shown(review.email)],
    [copy.specialization, review.specialization || copy.notProvided], [copy.licenseNumber, review.licenseNumber || copy.notProvided],
    [copy.status, review.verificationStatus || copy.notProvided],
    [copy.identityCheck, review.isIdentityVerified ? copy.identityPassed : copy.identityNotPassed],
    [copy.automaticCheck, review.isDiplomaAutoVerified ? copy.automaticPassed : copy.automaticNotPassed],
  ] : [];

  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !saving) setOpen(false); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={event => { if (finished.current) event.preventDefault(); onClosed(finished.current); }}>
        <DialogHeader>
          <DialogTitle>{copy.dialogTitle}</DialogTitle>
          <DialogDescription>{copy.dialogDescription}</DialogDescription>
        </DialogHeader>
        {problem && <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert>}
        {loadFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <p>{copy.detailFailed}</p><Button size="sm" variant="outline" onClick={() => void load()}>{copy.retry}</Button>
          </div>
        ) : !review ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.detailLoading}</p>
        ) : (
          <div className="space-y-5 text-sm">
            <dl className="grid gap-3 sm:grid-cols-2">{facts.map(([label, value]) => (
              <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="break-words font-medium">{value}</dd></div>
            ))}</dl>
            <section aria-labelledby={`${id}-diploma`} className="space-y-2">
              <h3 id={`${id}-diploma`} className="font-semibold">{copy.diploma}</h3>
              {review.diplomaViewUrl ? <>
                <a href={review.diplomaViewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline">
                  {copy.openDiploma}<ExternalLink aria-hidden="true" className="h-4 w-4" /></a>
                <p className="text-muted-foreground">{copy.diplomaLinkNote}</p>
                <Button size="sm" variant="outline" onClick={() => void load()} disabled={saving !== null}>{copy.reload}</Button>
              </> : <p>{copy.noDiploma}</p>}
            </section>
            <section aria-labelledby={`${id}-text`} className="space-y-2">
              <h3 id={`${id}-text`} className="font-semibold">{copy.extractedText}</h3>
              <p>{copy.automaticTextWarning}</p>
              {/* Focusable: a long text scrolls, and a keyboard user must be able to scroll it. */}
              <p tabIndex={0} role="group" aria-labelledby={`${id}-text`} className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-3">
                {review.extractedText || copy.noExtractedText}</p>
            </section>
            <div className="space-y-2">
              <Label htmlFor={`${id}-note`}>{copy.note}</Label>
              <Textarea id={`${id}-note`} rows={3} required value={note} maxLength={reviewPolicy.noteMaxLength} disabled={saving !== null}
                aria-describedby={`${id}-hint`} onChange={event => setNote(event.target.value)} />
              <p id={`${id}-hint`} className="text-muted-foreground">
                {copy.noteHint.replace('{min}', String(reviewPolicy.noteMinLength)).replace('{max}', String(reviewPolicy.noteMaxLength))}</p>
            </div>
            {blocked && <p id={`${id}-blocked`} className="font-medium text-destructive">{blocked}</p>}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={saving !== null}>{copy.cancel}</Button>
          <Button variant="destructive" onClick={() => void decide('REJECT')} disabled={!review || !noteReady || saving !== null}>
            {saving === 'REJECT' ? copy.saving : copy.reject}</Button>
          <Button onClick={() => void decide('APPROVE')} disabled={!review || !noteReady || !!blocked || saving !== null}
            aria-describedby={blocked ? `${id}-blocked` : undefined}>{saving === 'APPROVE' ? copy.saving : copy.approve}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
