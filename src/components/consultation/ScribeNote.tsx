import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import copy from '@/content/consultation.json';
import { useToast } from '@/hooks/use-toast';
import { api, HttpResponseError, rejectionReason, serviceMessage } from '@/lib/api';

const SIGNED_OUT = 401;

/** Asks for the note of the visit. Only the service's own confirmation counts as saved; otherwise the doctor gets the text to copy. */
export function ScribeNote({ appointmentId, patientId, transcript, onSignedOut }: {
  appointmentId: string; patientId?: string; transcript: () => string; onSignedOut: () => void }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [unsavedNote, setUnsavedNote] = useState('');
  const save = async () => {
    setBusy(true);
    try {
      const answer = await api.post('/ai/summarize', { appointmentId, transcript: transcript(), patientId });
      if (typeof answer?.summary !== 'string' || !answer.summary.trim()) throw new Error('INVALID_NOTE');
      setUnsavedNote(answer.savedToRecord === true ? '' : answer.summary);
      if (answer.savedToRecord === true) toast({ title: copy.noteSavedTitle, description: copy.noteSavedDescription });
    } catch (error) {
      // A refusal (403) belongs to this action only; it says nothing about the session.
      if (error instanceof HttpResponseError && error.status === SIGNED_OUT) { onSignedOut(); return; }
      toast({ variant: 'destructive', title: copy.noteFailedTitle, description: serviceMessage(error) ?? rejectionReason(error) ?? copy.noteFailedDescription });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-3 space-y-3">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void save()}
        className="text-xs border-emerald-500/30 bg-transparent text-emerald-400 hover:bg-emerald-500/10">
        {busy && <Loader2 aria-hidden="true" className="mr-2 h-3 w-3 animate-spin" />}{copy.saveNote}
      </Button>
      {unsavedNote && <div className="space-y-2">
        <p role="alert" className="text-sm text-slate-200">{copy.noteNotSaved}</p>
        <textarea readOnly aria-label={copy.noteText} value={unsavedNote} rows={10} onFocus={event => event.target.select()}
          className="w-full rounded-lg border border-white/10 bg-slate-800 p-2 text-sm text-slate-200" />
      </div>}
    </div>
  );
}
