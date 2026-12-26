/**
 * Tells the popup and the toolbar icon that a request left its queue. The site's answer follows this call, and a lock or
 * reset goes on to the next request, so a failure here is logged and never stops either. The error itself is not logged:
 * it can hold request data.
 */
export function publishRemoval(publish: () => void): void {
  try {
    publish();
  } catch {
    console.error('Could not update the request queue');
  }
}
