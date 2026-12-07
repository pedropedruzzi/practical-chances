import { createElement, Fragment, type ReactNode } from 'react';

/** Joins text and elements into one node, for messages that embed markup (<b>, <code>) passed in by the caller. */
export function rich(...parts: ReactNode[]): ReactNode {
  return createElement(Fragment, null, ...parts);
}
