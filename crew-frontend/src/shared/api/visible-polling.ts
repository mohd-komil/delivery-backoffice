/** Suspends background requests while the app is hidden and disposes all listeners. */
export function pollWhileVisible(poll: () => Promise<void>, intervalMs: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const updateTimer = () => {
    if (timer) clearInterval(timer);
    timer = document.visibilityState === 'visible'
      ? setInterval(() => { if (document.visibilityState === 'visible') void poll(); }, intervalMs) : undefined;
  };
  updateTimer();
  document.addEventListener('visibilitychange', updateTimer);
  return () => { if (timer) clearInterval(timer); document.removeEventListener('visibilitychange', updateTimer); };
}
