import { Info } from "lucide-react";
import { appointmentPolicyContent } from "@/lib/appointment-policy";

/** The cancellation and missed-appointment policy (O4), shown where patients book and manage appointments. */
export function AppointmentPolicyNotice() {
    return (
        <section aria-labelledby="appointment-policy-title" className="rounded-xl border bg-muted/30 p-4 text-sm">
            <h3 id="appointment-policy-title" className="font-semibold text-foreground flex items-center gap-2">
                <Info aria-hidden="true" className="h-4 w-4 text-primary" /> {appointmentPolicyContent.title}
            </h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                {appointmentPolicyContent.lines.map(line => <li key={line}>{line}</li>)}
            </ul>
        </section>
    );
}
