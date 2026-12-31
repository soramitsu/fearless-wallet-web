import { vi } from 'vitest';

/** What `work` gives, with the timers it waits for run at once. Needs `vi.useFakeTimers()`. */
export async function onFakeClock<T>(work: Promise<T>, limitMs = 180_000): Promise<T> {
  let settled = false;
  const done = () => { settled = true; };

  work.then(done, done);
  for (let waited = 0; !settled && waited < limitMs; waited += 250) await vi.advanceTimersByTimeAsync(250);

  return work;
}
