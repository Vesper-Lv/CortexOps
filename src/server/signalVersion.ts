// Every mutation must invalidate even a version written in the same millisecond.
export function nextSignalVersion(updatedAt: Date): Date {
  return new Date(Math.max(Date.now(), updatedAt.getTime() + 1));
}
