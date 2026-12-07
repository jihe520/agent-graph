import type { Translate } from './dsh.ts'

/** Age in dsh's words: 刚刚, 5 分钟, 3 小时, 2 天 (now, 5m, 3h, 2d). */
export function age(t: Translate, at: number, now: number): string {
  const minutes = (now - at) / 60_000
  if (minutes < 1) return t('time.now')
  if (minutes < 60) return t('time.m', { n: Math.floor(minutes) })
  if (minutes < 1440) return t('time.h', { n: Math.floor(minutes / 60) })
  return t('time.d', { n: Math.floor(minutes / 1440) })
}

/** Elapsed time of a running turn: 40 秒, 3 分钟, 1 小时 20 分. */
export function elapsed(t: Translate, ms: number): string {
  const seconds = Math.max(0, ms / 1000)
  if (seconds < 60) return t('dur.s', { n: Math.floor(seconds) })
  if (seconds < 3600) return t('dur.m', { n: Math.floor(seconds / 60) })
  return t('dur.hm', { h: Math.floor(seconds / 3600), m: Math.floor((seconds % 3600) / 60) })
}

export function shortSha(id: string): string {
  return id.slice(0, 7)
}

/** A path for display: the home directory as ~. */
export function displayPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')
}
