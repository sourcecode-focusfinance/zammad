// Group names: Zammad stores nested groups as a path, "Support::IT::Hardware".
// The last part is the group itself; the one before it is its parent.
export function groupParts(fullName = '') {
  const parts = String(fullName).split('::').map((p) => p.trim()).filter(Boolean)
  const last = parts.pop() || ''
  return {
    last,
    parent: parts.length ? parts[parts.length - 1] : '',
    path: [...parts, last].join(' / '),
    depth: parts.length, // 0 = top-level group
  }
}
