import { Link } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import copy from "@/content/identity-check.json";
import { sessionAccess } from "@/lib/session-identity";
import { getUser } from "@/lib/secure-storage";

/** The services refuse most data until the photo ID check is done. Without this the pages could only say "could not be loaded". */
export function IdentityCheckNotice({ userRole }: { userRole: string }) {
  if (userRole !== "patient" && userRole !== "doctor") return null;
  const user = getUser<{ isIdentityVerified?: boolean; identityStatus?: string; verificationStatus?: string }>();
  const open = user?.isIdentityVerified === false && user.identityStatus !== "VERIFIED"
    && !(userRole === "doctor" && user.verificationStatus === "APPROVED");
  if (!open) return null;
  return (
    <section aria-label={copy.title} className="mb-4 md:mb-6 rounded-2xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex gap-3 min-w-0 flex-1 basis-72">
        <ShieldAlert aria-hidden="true" className="h-5 w-5 mt-0.5 flex-shrink-0 text-primary" />
        <div className="text-sm">
          <h2 className="font-semibold text-foreground">{copy.title}</h2>
          <p className="text-muted-foreground">{copy[userRole]} {copy.done}</p>
        </div>
      </div>
      <Link to={sessionAccess.loginPath} className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90">{copy.action}</Link>
    </section>
  );
}
