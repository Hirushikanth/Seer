// axe-core smoke helper for component and screen tests. color-contrast is disabled because
// jsdom has no layout/paint to compute rendered colours; contrast is verified in the browser.
import axe from 'axe-core';
import { expect } from 'vitest';

export interface A11yCheckOptions {
  readonly disableRules?: readonly string[];
}

export async function expectNoA11yViolations(
  container: Element,
  options: A11yCheckOptions = {},
): Promise<void> {
  const rules: Record<string, { enabled: boolean }> = { 'color-contrast': { enabled: false } };
  for (const rule of options.disableRules ?? []) rules[rule] = { enabled: false };
  const results = await axe.run(container, { rules });
  const messages = results.violations.map((violation) => {
    const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
    return `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help} [${targets}]`;
  });
  expect(messages, messages.join('\n') || 'expected no accessibility violations').toEqual([]);
}
