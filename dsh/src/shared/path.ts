/** Path helpers usable in the browser, where node:path is not available. Paths are `/`-separated. */
export function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed
}
