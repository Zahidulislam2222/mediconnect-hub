import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { CredentialReviewDialog } from '@/components/admin/CredentialReviewDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { doctorLabel, loadWaitingDoctors, reviewContent as copy, shown, type WaitingDoctor } from '@/lib/credential-review';

interface Props {
  /** Ends the page's session on a 401; true when it did. */
  onAuthError: (error: unknown) => boolean;
  /** A decision was saved, so the page's own doctor list is out of date. */
  onDecided: () => void;
}

/** Doctors whose credentials an administrator still has to approve or reject. */
export function CredentialReviews({ onAuthError, onDecided }: Props) {
  const [waiting, setWaiting] = useState<WaitingDoctor[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<WaitingDoctor | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef(0);
  const authError = useRef(onAuthError);
  authError.current = onAuthError;

  const load = useCallback(async () => {
    const own = ++request.current;
    setFailed(false);
    try {
      const list = await loadWaitingDoctors();
      if (own === request.current) setWaiting(list);
    } catch (error) {
      if (own !== request.current || authError.current(error)) return;
      setWaiting(null); setFailed(true);
    }
  }, []);
  useEffect(() => { const requests = request; void load(); return () => { requests.current++; }; }, [load]);

  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle ref={heading} tabIndex={-1} className="flex items-center gap-2 focus:outline-none">
          {copy.title}{waiting && <Badge variant="secondary">{waiting.length}</Badge>}
        </CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <p>{copy.loadFailed}</p><Button size="sm" variant="outline" onClick={() => void load()}>{copy.retry}</Button>
          </div>
        ) : !waiting ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />{copy.loading}</p>
        ) : waiting.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy.empty}</p>
        ) : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>{copy.columnName}</TableHead><TableHead>{copy.columnSpecialization}</TableHead>
              <TableHead>{copy.columnSince}</TableHead><TableHead>{copy.columnActions}</TableHead>
            </TableRow></TableHeader>
            <TableBody>{waiting.map(doctor => (
              <TableRow key={doctor.doctorId}>
                <TableCell className="font-medium">{shown(doctor.name)}</TableCell>
                <TableCell>{doctor.specialization || copy.notProvided}</TableCell>
                <TableCell>{doctor.createdAt ? new Date(doctor.createdAt).toLocaleDateString() : copy.notProvided}</TableCell>
                <TableCell><Button size="sm" variant="outline" aria-label={copy.reviewDoctor.replace('{name}', () => doctorLabel(doctor))}
                  onClick={() => setSelected(doctor)}>{copy.review}</Button></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        )}
      </CardContent>
      {selected && <CredentialReviewDialog key={selected.doctorId} doctor={selected} onAuthError={onAuthError}
        onListChanged={() => void load()} onDecided={() => { void load(); onDecided(); }}
        // The row that opened a finished review is gone, so the focus moves to the section instead.
        onClosed={finished => { setSelected(null); if (finished) heading.current?.focus(); }} />}
    </Card>
  );
}
