/** Equal-power law. The two gains sum to constant POWER, not constant amplitude. */
export function clamp(n: number, min = 0, max = 1): number { return Math.max(min, Math.min(max, n)); }
export function crossfaderGains(position: number): [number, number] {
  const x = clamp(position);
  return [Math.cos(x * Math.PI / 2), Math.sin(x * Math.PI / 2)];
}
export function positionAt(offset: number, startedAt: number, currentTime: number, rate: number, duration: number): number {
  return clamp(offset + Math.max(0, currentTime - startedAt) * rate, 0, duration);
}
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00';
  const t = Math.floor(Math.max(0, seconds));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
