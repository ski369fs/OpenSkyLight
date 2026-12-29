export type RecipeGroup = { heading?: string; lines: string[] }
export interface RecipeContent {
  title: string
  ingredients: RecipeGroup[]
  instructions: RecipeGroup[]
  author?: string
  yield?: string
  prep?: string
  cook?: string
  total?: string
  notes?: string[]
  image?: string
}

export type RecipeStatus = 'queued' | 'importing' | 'imported' | 'link-only' | 'failed'
export type RecipeSummary = {
  id: string
  title: string
  url: string | null
  status: RecipeStatus
  unread: boolean
  opened: string | null
  message: string | null
}
export type Recipe = RecipeSummary & { content: RecipeContent | null }
export type RecipeNotice = { id: string; action: 'queued' | 'ready' | 'open' | 'changed' }
