import { useEffect, useEffectEvent, useState } from 'react'
import type { Location, Lookup } from '../../shared/contracts/navigation'
import type { Ref } from '../../shared/domain'
import { Failure } from '../components'
import { Inspector } from './inspector'
import type { InspectMode } from './inspector'
import type { SymbolTarget } from './tokens'
import { useLookup, useSource } from './queries'

export function Inspect({
  spot,
  refId,
  open,
  close,
  hold,
  leave,
  pin,
}: {
  spot: SymbolTarget
  refId: Ref
  open: (where: Location, provider?: Lookup['provider']) => void
  close: () => void
  hold: () => void
  leave: () => void
  pin: () => void
}) {
  const [mode, change] = useState<InspectMode>('definition')
  const { sha, path, name, line, column, anchor } = spot
  const origin = { path, name, line, column }
  const query = useLookup(
    { ref: refId, sha, query: { kind: mode === 'references' ? 'references' : 'definition', origin } },
    !!sha,
  )
  const result = query.data
  const target = result?.results[0]
  const preview = useSource({ ref: refId, sha, path: target?.path ?? path }, !!target && mode === 'peek')
  const follow = (row: Location) => open(row, result?.provider)
  const navigate = useEffectEvent(follow)
  useEffect(() => {
    if (
      spot.direct &&
      mode === 'definition' &&
      !query.isFetching &&
      !query.error &&
      result?.resolved &&
      target
    ) {
      navigate(target)
    }
  }, [spot.direct, mode, query.isFetching, query.error, result, target])
  if (
    !spot.direct &&
    mode === 'definition' &&
    !query.isFetching &&
    ((!result?.results.length && !result?.more) || query.error)
  ) {
    return null
  }
  const error = !sha ? (
    <Failure compact error="The original revision is unavailable." />
  ) : query.error ? (
    <Failure compact error={query.error} retry={() => query.refetch()} />
  ) : mode === 'peek' && preview.error ? (
    <Failure compact error={preview.error} retry={() => preview.refetch()} />
  ) : null
  return (
    <Inspector
      name={name}
      anchor={anchor}
      sha={sha}
      mode={mode}
      lookup={result}
      peek={preview.data}
      open={follow}
      change={(next) => {
        pin()
        change(next)
      }}
      close={close}
      hold={hold}
      leave={leave}
      failure={error}
      more={() => {
        pin()
        query.more()
      }}
      busy={query.isFetching}
      pause={query.pause}
    />
  )
}
