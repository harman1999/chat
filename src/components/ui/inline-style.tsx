"use client";

import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ElementType, type Ref } from "react";

/** Style values are plain strings (give lengths their unit): `{ width: "40%", "--tint": "#fff" }`. */
export type InlineStyle = Record<string, string>;

const dashed = (name: string) => (name.startsWith("--") ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));

/**
 * Applies computed styles (a width from data, a colour someone picked) without a `style="…"`
 * attribute, which the page's Content-Security-Policy forbids. The values are set one by one
 * through the element's style object, which the policy allows, before the browser paints.
 *
 * Prefer a class whenever the value comes from a short, known list; this is for the rest.
 * The server's HTML carries no style for these, so a value that decides the layout shows
 * the element unstyled for the instant before scripts run: use it for bars, tints and sizes
 * that are filled in after data arrives, not for anything the first paint must get right.
 */
export function useInlineStyle<T extends HTMLElement | SVGElement>(style: InlineStyle | undefined): Ref<T> {
  const ref = useRef<T>(null);
  const key = JSON.stringify(style ?? {});
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const applied = Object.entries(JSON.parse(key) as InlineStyle);
    for (const [name, value] of applied) element.style.setProperty(dashed(name), value);
    return () => {
      for (const [name] of applied) element.style.removeProperty(dashed(name));
    };
  }, [key]);
  return ref;
}

type BoxProps<T extends ElementType> = { as?: T; css: InlineStyle } & Omit<ComponentPropsWithoutRef<T>, "style">;

/** An element (a `div` unless `as` says otherwise) with computed styles applied the way `useInlineStyle` does. */
export function Box<T extends ElementType = "div">({ as, css, ...props }: BoxProps<T>) {
  const Tag = (as ?? "div") as ElementType;
  const ref = useInlineStyle<HTMLElement>(css);
  return <Tag ref={ref} {...props} />;
}
