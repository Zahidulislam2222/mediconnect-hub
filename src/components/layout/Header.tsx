import { MessageSquare } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import copy from "@/content/signed-in-layout.json";

interface HeaderProps {
  title: string;
  subtitle?: string;
  userRole: "patient" | "doctor" | "admin" | "staff";
}

export function Header({ title, subtitle, userRole }: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-background/80 backdrop-blur-xl px-6 py-2">
      <div className="min-w-0">
        <h1 className="font-display text-xl font-semibold text-foreground">{title}</h1>
        {subtitle && (
          <p className="text-sm text-muted-foreground">{subtitle}</p>
        )}
      </div>
      {(userRole === "patient" || userRole === "doctor") && (
        <Button asChild variant="ghost" size="icon" className="h-9 w-9 flex-shrink-0 rounded-xl hover:bg-secondary">
          <Link to={`/${userRole}/messages`} aria-label={copy.messages} title={copy.messages}>
            <MessageSquare aria-hidden="true" className="h-[18px] w-[18px] text-muted-foreground" />
          </Link>
        </Button>
      )}
    </header>
  );
}
