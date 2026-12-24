import { KeyRound, Loader2 } from "lucide-react";
import { PasswordRules } from "@/components/auth/PasswordRules";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signUpContent as copy } from "@/lib/sign-up-policy";

/** An invited person replaces the temporary password at the first sign-in. */
export function FirstPassword({ value, onChange, loading, onSubmit }: { value: string; onChange: (value: string) => void; loading: boolean; onSubmit: () => void }) {
  return (
    <Card className="shadow-elevated border-border/50">
      <CardHeader className="text-center pb-2">
        <div aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 mx-auto mb-4">
          <KeyRound className="h-6 w-6 text-primary" />
        </div>
        <CardTitle className="text-2xl font-bold">{copy.firstPasswordTitle}</CardTitle>
        <CardDescription>{copy.firstPasswordDescription}</CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
          <div className="space-y-2">
            <Label htmlFor="first-password">{copy.firstPasswordLabel}</Label>
            <Input id="first-password" type="password" autoComplete="new-password" aria-describedby="first-password-rules" required autoFocus
              value={value} onChange={event => onChange(event.target.value)} />
            <PasswordRules id="first-password-rules" />
          </div>
          <Button type="submit" className="w-full" disabled={loading || !value}>
            {loading ? <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" /> : null}{copy.firstPasswordSubmit}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
