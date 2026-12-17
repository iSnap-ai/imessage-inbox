import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { navigate } from './navigation';

/**
 * `next/link` for the built UI: an `<a href>`. A primary-button click with no
 * modifier key and no `target` stays in the page (pushState); every other
 * click is left to the browser.
 */
export default function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || rest.target) return;
    e.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handle} {...rest} />;
}
