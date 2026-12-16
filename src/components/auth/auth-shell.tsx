import { AuthLayout, AUTH_CARD } from "./auth-layout";

/** What the sign-in pages share: the layout, a left-aligned title and optional line, then the content in a card. */
export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <AuthLayout>
      <AuthHeading title={title} subtitle={subtitle} />
      {children}
    </AuthLayout>
  );
}

/** The page's heading: the first thing a screen reader reaches. */
export function AuthHeading({ title, subtitle }: { title: string; subtitle?: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight text-fg">{title}</h1>
      {subtitle && <p className="mt-1.5 text-sm text-fg-muted">{subtitle}</p>}
    </div>
  );
}

export { AUTH_CARD };
