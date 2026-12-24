import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  Investigation,
  Location,
  Lookup,
  Revision,
  SourceFile,
} from '../../shared/contracts/navigation'
import { repositoryPathLimit } from '../../shared/contracts/navigation'
import { call } from '../api'
import { Failure } from '../components'
import { useApp, useDebounce } from '../core'
import { Coverage, QuickOpen, Repository } from './search'
import type { SearchMode } from './search'

function useIdentity() {
  const { profile } = useApp()
  return [profile.host, profile.login]
}

export function useSource(file: SourceFile, enabled = true) {
  return useQuery({
    queryKey: ['code', ...useIdentity(), file.ref.repo, file.sha, file.path],
    queryFn: () => call('readSource', file),
    enabled,
    staleTime: Infinity,
    gcTime: 60_000,
    networkMode: 'always',
  })
}
export function useLookup(input: Investigation, enabled = true) {
  const { prefs } = useApp()
  const next = useRef(false)
  const [continuation, start] = useState<AbortController>()
  const key = JSON.stringify(input)
  useEffect(() => () => continuation?.abort(), [continuation, key, enabled, prefs.semanticNavigation])
  const result = useQuery({
    queryKey: ['lookup', ...useIdentity(), prefs.semanticNavigation, input],
    queryFn: () => {
      const expand = next.current
      next.current = false
      return call('investigate', { ...input, expand })
    },
    enabled,
    gcTime: 20_000,
    staleTime: 0,
    networkMode: 'always',
  })
  async function resume() {
    if (result.isFetching || !enabled || continuation) {
      return
    }
    const cycle = new AbortController()
    start(cycle)
    try {
      // Grow coverage in pages after an explicit action. Do not start
      // another batch after the user changes the query or leaves the file.
      let scanned = result.data?.scanned
      for (let page = 0; page < 16 && !cycle.signal.aborted; page++) {
        next.current = true
        const update = await result.refetch()
        if (update.error || !update.data?.more || update.data.scanned === scanned) {
          break
        }
        scanned = update.data.scanned
      }
    } finally {
      start(undefined)
    }
  }
  return {
    ...result,
    more: () => void resume(),
    pause: continuation ? () => continuation.abort() : undefined,
  }
}
function usePaths(revision: Revision, query: string, enabled = true) {
  const list = useQuery({
    queryKey: ['directory', ...useIdentity(), revision.ref.repo, revision.sha],
    queryFn: () => call('directory', { ...revision, more: true }),
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 120_000,
    enabled,
  })
  const lower = useMemo(() => list.data?.paths.map((p) => p.toLowerCase()), [list.data])
  const term = useDeferredValue(query.trim().toLowerCase())
  const paths = useMemo(() => {
    const all = list.data?.paths ?? []
    if (!lower || !term) {
      return all
    }
    const names: Array<string> = [],
      folders: Array<string> = []
    for (let i = 0; i < lower.length; i++) {
      const value = lower[i],
        path = all[i]
      if (!value || !path) {
        continue
      }
      const where = value.lastIndexOf(term)
      if (where < 0) {
        continue
      }
      if (where > value.lastIndexOf('/')) {
        names.push(path)
      } else {
        folders.push(path)
      }
    }
    return names.concat(folders)
  }, [list.data, lower, term])
  return {
    matches: term === query.trim().toLowerCase() ? paths : [],
    busy: list.isFetching,
    hint: list.error ? (
      <Failure error={list.error} retry={() => list.refetch()} compact />
    ) : list.data?.incomplete ? (
      <div className="nav-coverage">
        Partial tree
        {list.data.paths.length < repositoryPathLimit ? (
          <button
            type="button"
            className="link"
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            Load more folders
          </button>
        ) : (
          ' · Path limit reached'
        )}
      </div>
    ) : null,
  }
}

export function BrowseTree({ file, open }: { file: SourceFile; open: (row: Location) => void }) {
  const [filter, search] = useState('')
  const results = usePaths(file, filter)
  return (
    <Repository
      {...results}
      query={filter}
      search={search}
      activePath={file.path}
      sha={file.sha}
      open={open}
    />
  )
}

export function Palette({
  initial,
  head,
  base,
  start,
  close,
  open,
}: {
  initial: Revision
  head: string
  base: string
  start: SearchMode
  close: () => void
  open: (sha: string, row: Location, provider?: Lookup['provider']) => void
}) {
  const [mode, switchMode] = useState(start)
  const [sha, revision] = useState(initial.sha)
  const [query, search] = useState('')
  const term = useDebounce(query, 200)
  const current = { ref: initial.ref, sha }
  const files = usePaths(current, query, mode === 'files')
  const symbols = useLookup(
    { ...current, query: { kind: 'symbols', term: term.trim() } },
    mode === 'symbols' && term === query,
  )
  const results =
    mode === 'files'
      ? files
      : {
          matches: term === query ? (symbols.data?.results ?? []) : [],
          busy: symbols.isFetching || term !== query,
          hint: symbols.error ? (
            <Failure compact error={symbols.error} retry={() => symbols.refetch()} />
          ) : symbols.data ? (
            <Coverage
              lookup={symbols.data}
              busy={symbols.isFetching}
              more={symbols.more}
              pause={symbols.pause}
            />
          ) : null,
        }
  return (
    <QuickOpen
      {...results}
      mode={mode}
      switchMode={switchMode}
      query={query}
      search={search}
      base={base}
      head={head}
      sha={sha}
      revision={revision}
      close={close}
      open={(row) => open(sha, row, mode === 'symbols' ? symbols.data?.provider : undefined)}
    />
  )
}
