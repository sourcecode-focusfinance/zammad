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

// A steady colour per set of initials: the same person always gets the same one.
// Mid-dark tones that keep white text readable, in light and dark mode.
const AVATAR_COLORS = ['#2f6fdb', '#7b4fd6', '#c2410c', '#0f8a6a', '#b4235a', '#3a7d1f', '#8a5a00', '#0e7490', '#6d4c8f', '#b23b3b', '#4b5fbd', '#5b6b2a']
export function avatarColor(initials = '') {
  let h = 0
  for (const ch of initials.toUpperCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}
