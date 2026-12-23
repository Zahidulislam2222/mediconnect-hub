import { useEffect, useRef } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { earliestBirthDate, latestBirthDate } from '@/lib/birth-date';

interface Props { id: string; label: string; why: string; value: string; onChange: (value: string) => void; focusOnOpen?: boolean; className?: string }

/** The date of birth with the reason it is asked for. */
export function BirthDateField({ id, label, why, value, onChange, focusOnOpen = false, className }: Props) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focusOnOpen) input.current?.focus(); }, [focusOnOpen]);
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm font-medium">{label}</Label>
      <Input ref={input} id={id} type="date" autoComplete="bday" min={earliestBirthDate} max={latestBirthDate()} value={value}
        aria-describedby={`${id}-why`} onChange={event => onChange(event.target.value)} className={className} />
      <p id={`${id}-why`} className="text-xs text-muted-foreground">{why}</p>
    </div>
  );
}
