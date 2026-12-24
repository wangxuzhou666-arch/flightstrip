// The five groups on the overview, in the order they run from top to bottom. What belongs in each is written in the
// prompt in server/categories.ts; the names on the page are the group.* messages in shared/i18n.
export const CATEGORIES = ['work', 'startup', 'learning', 'life', 'tools'] as const

export type Category = (typeof CATEGORIES)[number]
