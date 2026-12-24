import { useEffect, useState } from "react";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinState, joinText, type JoinableAppointment } from "@/lib/appointment-policy";

const REFRESH_MS = 15_000; // how soon an open page notices that joining opened or closed

/** Joining a video visit checks the patient in, which the booking service accepts only near the start time. */
export function JoinVisitButton({ appointment, label, className, onJoin }: {
    appointment: JoinableAppointment; label: string; className?: string; onJoin: () => void;
}) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), REFRESH_MS);
        return () => window.clearInterval(timer);
    }, []);

    const state = joinState(appointment, now);
    if (state !== "open") return <p className="text-xs text-muted-foreground sm:max-w-[14rem]">{joinText[state]}</p>;
    return (
        <Button size="sm" className={className} onClick={onJoin}>
            <Video aria-hidden="true" className="h-4 w-4 mr-1" /> {label}
        </Button>
    );
}
