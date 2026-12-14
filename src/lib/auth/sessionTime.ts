import { getHCMDateKey, getHCMDayRangeExclusive, serverClock } from '@/lib/time';

/**
 * Returns the exact next 00:00:00.000 timestamp in Asia/Ho_Chi_Minh (+07:00).
 * Maximum session lifetime is 24 hours; every session expires right at 00:00 VN.
 */
export function getNextHCMMidnightMs(nowMs: number = serverClock.nowMs()): number {
  const todayKey = getHCMDateKey(new Date(nowMs));
  const { to } = getHCMDayRangeExclusive(todayKey);
  return Date.parse(to);
}
