import { ReactNode, useState } from "react";
import { Menu, HeartPulse } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import copy from "@/content/signed-in-layout.json";
import { Sidebar } from "./Sidebar";
import { Header } from "./Header";
import { IdentityCheckNotice } from "./IdentityCheckNotice";

interface DashboardLayoutProps {
  children: ReactNode;
  title: string;
  subtitle?: string;
  userRole: "patient" | "doctor" | "admin" | "staff";
  userName: string;
  userAvatar: string;
  onLogout: () => void;
}

export function DashboardLayout({
  children,
  title,
  subtitle,
  userRole,
  userName,
  userAvatar,
  onLogout,
}: DashboardLayoutProps) {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  return (
    <div className="min-h-screen bg-background">
      <a href="#page-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:text-foreground focus:shadow-card">
        {copy.skipToContent}
      </a>
      {/* Mobile Header */}
      <div className="md:hidden fixed top-0 left-0 right-0 h-14 bg-background/95 backdrop-blur-md border-b border-border z-40 flex items-center justify-between px-4 safe-top">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-foreground text-background">
            <HeartPulse aria-hidden="true" className="h-4 w-4" />
          </div>
          <span className="font-display text-base font-bold">{copy.brand}</span>
        </div>
        <Sheet open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}>
          <SheetTrigger asChild>
            <button
              type="button"
              aria-label={copy.openMenu}
              className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-secondary transition-colors"
            >
              <Menu aria-hidden="true" className="h-5 w-5 text-foreground/70" />
            </button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 p-0 md:hidden" onClick={(event) => {
            // A chosen page closes the menu, also when it is the page already open.
            if ((event.target as HTMLElement).closest("a")) setIsMobileMenuOpen(false);
          }}>
            <SheetTitle className="sr-only">{copy.menuTitle}</SheetTitle>
            <SheetDescription className="sr-only">{copy.mainNavigation}</SheetDescription>
            <Sidebar
              className="static w-full border-r-0"
              collapsible={false}
              userRole={userRole}
              userName={userName}
              userAvatar={userAvatar}
              onLogout={() => {
                onLogout();
                setIsMobileMenuOpen(false);
              }}
            />
          </SheetContent>
        </Sheet>
      </div>

      {/* Desktop Sidebar */}
      <Sidebar
        className="hidden md:flex"
        userRole={userRole}
        userName={userName}
        userAvatar={userAvatar}
        onLogout={onLogout}
      />

      {/* Main Content */}
      <div className="md:pl-64 pt-14 md:pt-0 transition-all duration-200">
        <Header title={title} subtitle={subtitle} userRole={userRole} />
        <main id="page-content" tabIndex={-1} className="p-4 md:p-6 safe-bottom"><IdentityCheckNotice userRole={userRole} />{children}</main>
      </div>
    </div>
  );
}
