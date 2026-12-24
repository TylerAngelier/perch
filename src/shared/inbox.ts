import type { InboxFilter } from './contracts/settings'
export const scopes: Record<InboxFilter['view'], string> = {
  inbox: '',
  mine: 'author:@me',
  requested: 'review-requested:@me',
  direct: 'user-review-requested:@me',
  teams: 'team-review-requested-user:@me',
  reviewed: 'reviewed-by:@me',
  involved: 'involves:@me',
  byme: '',
  drafts: '',
  conversations: '',
  search: '',
  saved: '',
}
