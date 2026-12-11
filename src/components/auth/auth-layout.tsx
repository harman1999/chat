import { MessagesSquare, ShieldCheck, Video, Workflow } from "lucide-react";
import { AppLogo } from "@/components/common";
import { APP } from "@/lib/constants";

const FEATURES = [
  { icon: MessagesSquare, text: "Channels, threads and direct messages" },
  { icon: Workflow, text: "Boards and workflows that keep work moving" },
  { icon: Video, text: "Calls and screen sharing built in" },
  { icon: ShieldCheck, text: "Two-factor, passkeys and single sign-on" },
] as const;

/** The card every sign-in page puts its form in. */
export const AUTH_CARD = "rounded-2xl border border-border bg-surface p-6 shadow-lg shadow-black/5 sm:p-7";

/**
 * The page behind every sign-in screen: a brand panel on wide screens, and the content (a form, a choice, a message) beside it.
 * On a phone only the content shows, under a small logo. The panel is decoration, so it is hidden from screen readers; the page's own
 * heading is the first thing they reach. Colours are the design tokens, so light and dark both work.
 */
export function AuthLayout({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <main className="grid min-h-[100dvh] bg-canvas lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <aside aria-hidden="true" className="relative hidden overflow-hidden border-r border-border bg-surface text-fg lg:flex lg:flex-col lg:justify-between lg:p-12 xl:p-16">
        {/* A faint accent glow in one corner and a fading grid: all from tokens, so light and dark both work. */}
        <div className="absolute inset-0 bg-[radial-gradient(60%_45%_at_8%_4%,color-mix(in_oklch,var(--accent)_14%,transparent),transparent_65%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:44px_44px] opacity-60 [-webkit-mask-image:radial-gradient(ellipse_at_40%_45%,black_25%,transparent_75%)] [mask-image:radial-gradient(ellipse_at_40%_45%,black_25%,transparent_75%)]" />

        <div className="relative flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-accent text-accent-fg shadow-sm">
            <AppLogo className="size-6" />
          </span>
          <span className="text-lg font-semibold tracking-tight">{APP.name}</span>
        </div>

        <div className="relative max-w-md space-y-8">
          <h2 className="text-balance text-4xl font-semibold leading-[1.1] tracking-tight xl:text-[2.75rem]">{APP.tagline}</h2>
          <ul className="space-y-3.5">
            {FEATURES.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-[0.95rem] text-fg-muted">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-subtle text-accent-subtle-fg">
                  <Icon className="size-4" />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>

        {/* A sketch of a conversation: pure decoration. */}
        <div className="relative max-w-sm space-y-2 rounded-2xl border border-border bg-canvas p-4 shadow-sm">
          <p className="text-2xs font-medium uppercase tracking-wider text-fg-subtle"># release</p>
          <div className="flex items-start gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-subtle text-2xs font-bold text-accent-subtle-fg">A</span>
            <p className="rounded-xl rounded-tl-sm bg-surface-subtle px-3 py-1.5 text-sm">The release is ready. Shipping at 4?</p>
          </div>
          <div className="flex items-start justify-end gap-2.5">
            <p className="rounded-xl rounded-tr-sm bg-accent px-3 py-1.5 text-sm text-accent-fg">Go. I&apos;ll watch the dashboards.</p>
          </div>
        </div>
      </aside>

      <div className="relative flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <div className="mb-8 flex items-center gap-2.5 lg:hidden">
          <span className="grid size-10 place-items-center rounded-xl bg-accent text-accent-fg shadow-sm">
            <AppLogo className="size-6" />
          </span>
          <span className="text-lg font-semibold tracking-tight text-fg">{APP.name}</span>
        </div>
        <div className={`w-full ${wide ? "max-w-md" : "max-w-sm"} motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-500`}>{children}</div>
      </div>
    </main>
  );
}
