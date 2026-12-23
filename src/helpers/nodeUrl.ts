/** The URL of a node as a list shows it. A provider's API key is in the path, the query or the user name, so only the host is left. */
export function nodeUrlLabel(url: string): string {
  try {
    const { protocol, host, href } = new URL(url);
    const shown = `${protocol}//${host}`;

    return href === shown || href === `${shown}/` ? shown : `${shown}/…`;
  } catch {
    return '…';
  }
}
