// Zammad state names can be renamed by an admin; state *types* cannot.
// Everything that depends on what a state means (colour, lane order, pending,
// closed) goes through the type. ticketStates() loads with ?expand=true, which
// adds `state_type` (the type's name) to each state.

export const typeOf = (s) => s?.state_type || s?.name || ''

export const isPending = (s) => typeOf(s).startsWith('pending')
export const isClosed = (s) => typeOf(s) === 'closed'
export const isNew = (s) => typeOf(s) === 'new'
export const isHidden = (s) => ['merged', 'removed'].includes(typeOf(s))

const LANE_ORDER = ['new', 'open', 'pending reminder', 'pending action', 'closed']
export const laneRank = (s) => {
  const i = LANE_ORDER.indexOf(typeOf(s))
  return i === -1 ? LANE_ORDER.length : i
}

// Board lanes keep pending grey; the ticket page and pickers use indigo.
export function toneOf(s, { pendingTone = 'indigo' } = {}) {
  const type = typeOf(s)
  if (type === 'new') return 'blue'
  if (type === 'open') return 'amber'
  if (type === 'closed') return 'green'
  if (type.startsWith('pending')) return pendingTone
  return 'grey'
}
