import { FileBadge } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { credentialStatus as copy, explainCredentialStatus, refusalReason, uploadCredentialsState } from '@/lib/credential-status';

/** Tells a doctor who is not approved yet what the status means and what to do next. */
export function CredentialStatusNotice({ status, note }: { status: unknown; note?: unknown }) {
  const explanation = explainCredentialStatus(status);
  if (!explanation) return null;
  const reason = refusalReason(status, note);
  return (
    <Alert role="status">
      <FileBadge aria-hidden="true" className="h-4 w-4" />
      <AlertTitle>{explanation.title}</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>{explanation.description}</p>
        {reason && <p className="break-words">{reason.label && <strong>{reason.label} </strong>}{reason.text}</p>}
        {explanation.canUpload && <Button asChild size="sm"><Link to="/auth" state={uploadCredentialsState}>{copy.upload}</Link></Button>}
      </AlertDescription>
    </Alert>
  );
}
