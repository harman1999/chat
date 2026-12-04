"use client";

import { Box, type InlineStyle } from "@/components/ui/inline-style";
import { cn } from "@/lib/utils";

/** A placeholder block. `css` is for a computed size, applied without a style attribute (see inline-style). */
export function Skeleton({ className, css, ...props }: Omit<React.ComponentProps<"div">, "style"> & { css?: InlineStyle }) {
  return <Box aria-hidden css={css ?? {}} className={cn("animate-pulse rounded-md bg-surface-active", className)} {...props} />;
}
