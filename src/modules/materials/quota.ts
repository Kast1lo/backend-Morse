const MB = 1024 * 1024;

/** The user's storage limit in bytes: Pro while `proUntil` is in the future. */
export function quotaBytes(
  proUntil: Date | null,
  now: Date,
  freeMb: number,
  proMb: number,
): { limit: number; plan: 'free' | 'pro' } {
  const pro = proUntil !== null && proUntil.getTime() > now.getTime();
  return { limit: (pro ? proMb : freeMb) * MB, plan: pro ? 'pro' : 'free' };
}
