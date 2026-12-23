import { onTestFinished, vi } from 'vitest';

const METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Records every console call of the test, as [method, ...arguments], and keeps the console silent until it ends. */
export function captureConsole(): unknown[][] {
  const lines: unknown[][] = [];
  const spies = METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push([method, ...args]);
    })
  );

  onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));

  return lines;
}
