/** Which lane each commit is drawn on. Pure; shared by the Host (assignment) and the browser (labels). */

export interface LaneCommit {
  id: string
  parents: readonly string[]
  subject: string
}

export interface LaneHead {
  /** Lane key, usually the branch name. */
  key: string
  tip: string
}

/**
 * Walk each head's first-parent chain in the given priority order (trunk first) and claim every
 * commit nobody has claimed yet. History left over belonged to branches that no longer exist; it
 * gets a synthetic `~name` lane, named after the branch its merge commit says it came from.
 * @param commits - newest first, topological order.
 * @param heads - lanes in priority order.
 * @returns lane key by commit id; every commit gets one.
 */
export function assignLanes(commits: readonly LaneCommit[], heads: readonly LaneHead[]): Map<string, string> {
  const byId = new Map(commits.map(commit => [commit.id, commit]))
  const lanes = new Map<string, string>()
  const claim = (start: string, key: string): void => {
    let id: string | undefined = start
    while (id !== undefined && !lanes.has(id)) {
      const commit = byId.get(id)
      if (commit === undefined) return
      lanes.set(id, key)
      id = commit.parents[0]
    }
  }
  for (const head of heads) claim(head.tip, head.key)

  const mergedFrom = new Map<string, string>()
  for (const commit of commits) {
    const second = commit.parents[1]
    if (second === undefined || mergedFrom.has(second)) continue
    const name = mergedBranchName(commit.subject)
    if (name !== null) mergedFrom.set(second, name)
  }
  const used = new Set(lanes.values())
  for (const commit of commits) {
    if (lanes.has(commit.id)) continue
    const base = `~${mergedFrom.get(commit.id) ?? commit.id.slice(0, 7)}`
    let key = base
    for (let n = 2; used.has(key); n++) key = `${base}#${n}`
    used.add(key)
    claim(commit.id, key)
  }
  return lanes
}

/**
 * The branch a merge commit's subject names, for git's and GitHub's default messages.
 * @param subject - commit subject line.
 * @returns the branch name, or null when the subject does not name one.
 */
export function mergedBranchName(subject: string): string | null {
  const local = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject)
  if (local?.[1] !== undefined) return local[1].replace(/^origin\//, '')
  const pull = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject)
  if (pull?.[1] !== undefined) return pull[1]
  return null
}

/** Is this lane synthetic, i.e. history of a branch that no longer exists? */
export function isSyntheticLane(key: string): boolean {
  return key.startsWith('~')
}

/** Display name of a lane: a branch name as is, a synthetic lane without its marker and suffix. */
export function laneLabel(key: string): string {
  return isSyntheticLane(key) ? key.slice(1).replace(/#\d+$/, '') : key
}
