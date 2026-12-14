/** Blocked script, storage or network: the page goes on without analytics. */
export function safely(action: () => void): void {
  try {
    action();
  } catch {
    // Analytics must never break the page.
  }
}
