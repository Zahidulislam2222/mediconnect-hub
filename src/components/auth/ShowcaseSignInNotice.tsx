import { Link } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { signInContent } from "@/lib/sign-in-recovery";

/** Shown instead of the sign-in and sign-up forms on the public static showcase, where no account can sign in (T7-21). */
export function ShowcaseSignInNotice() {
  return (
    <Card className="border-border shadow-lg" role="status">
      <CardHeader>
        <CardTitle className="text-2xl font-bold">{signInContent.showcaseUnavailableTitle}</CardTitle>
        <CardDescription>{signInContent.showcaseUnavailableDescription}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild className="w-full">
          <Link to="/">{signInContent.showcaseUnavailableAction}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
