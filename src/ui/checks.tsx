import { agentName } from './surface'
import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import {
  AlertCircle,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  Clipboard,
  ExternalLink,
  FileCode2,
  ListChecks,
  PanelRight,
  Play,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  X,
} from 'lucide-react'
import type { Check } from '../shared/domain'
import { urlFor } from '../shared/domain'
import { call } from './api'
import { q, short, useApp, usePublisher, when, fullDate } from './core'
import { useReview } from './reviewContext'
import {
  CI,
  Empty,
  Failure,
  IconBtn,
  Link,
  Loading,
  Menu,
  MenuItem,
  Spinner,
  checkState,
} from './components'
import { Markdown } from './markdown'
function runtime(c: Check) {
  if (!c.started) {
    return ''
  }
  if (!c.ended) {
    return when(c.started)
  }
  const elapsed = Math.max(1, Math.round((Date.parse(c.ended) - Date.parse(c.started)) / 1000))
  return elapsed < 60 ? elapsed + 's' : Math.floor(elapsed / 60) + 'm ' + (elapsed % 60) + 's'
}
function JobLog({ id, name }: { id: number; name: string }) {
  const { refId, ask } = useReview()
  const { copy } = useApp()
  const [term, search] = useState('')
  const area = useRef<HTMLPreElement>(null)
  const log = useQuery({
    queryKey: q(refId, 'job', id),
    queryFn: () => call('jobLog', { ref: refId, id }),
    staleTime: 300_000,
  })
  const text = log.data || ''
  const filtered = useMemo(() => {
    if (!term.trim()) {
      return text
    }
    const t = term.toLowerCase()
    return text
      .split('\n')
      .filter((l) => l.toLowerCase().includes(t))
      .join('\n')
  }, [term, text])
  if (log.isPending) {
    return <Loading label="Fetching job log…" />
  }
  if (log.error) {
    return <Failure compact error={log.error} retry={() => log.refetch()} />
  }
  return (
    <div className="job-log">
      <div className="row">
        <div className="searchbox grow">
          <Search size={14} />
          <input placeholder="Filter log lines…" value={term} onChange={(e) => search(e.target.value)} />
          {term && <IconBtn label="Clear filter" icon={X} onClick={() => search('')} />}
        </div>
        <IconBtn
          label="Jump to end"
          icon={ArrowDown}
          onClick={() => {
            if (area.current) {
              area.current.scrollTop = area.current.scrollHeight
            }
          }}
        />
        <IconBtn label="Copy displayed log" icon={Clipboard} onClick={() => copy(filtered)} />
        <button
          type="button"
          className="btn sm"
          onClick={() =>
            ask({
              label: name + ' · Log',
              text:
                'Inspect the GitHub Actions job log for ' +
                name +
                ' (job ID ' +
                id +
                '). Use perch_context section job. ' +
                (term ? 'I was looking at lines containing ' + term + '.' : ''),
            })
          }
        >
          <PanelRight size={13} />
          Ask {agentName}
        </button>
      </div>
      <pre ref={area}>{filtered || 'No matching log lines.'}</pre>
    </div>
  )
}
function CheckRow({ check: c }: { check: Check }) {
  const { pr, refId, go, ask, newer } = useReview()
  const { confirm, browse } = useApp()
  const [show, set] = useState(checkState(c.status) === 'fail')
  const [logs, showLogs] = useState(false)
  const logAvailable =
    !!c.jobId && !!c.ended && !['skipped', 'queued', 'pending', 'waiting', 'requested'].includes(c.status)
  const { pending, write } = usePublisher(refId)
  const id = Number(c.id)
  const tags = useQuery({
    queryKey: q(refId, 'annotations', c.id),
    queryFn: () => call('annotations', { ref: refId, id }),
    enabled: show && c.annotationCount > 0 && Number.isSafeInteger(id),
    staleTime: 300_000,
  })
  const state = checkState(c.status)
  async function rerun(what: 'job' | 'all' | 'failed') {
    if (!c.runId) {
      return
    }
    const title =
      what === 'job'
        ? 'Rerun this job'
        : what === 'failed'
          ? 'Rerun failed jobs'
          : 'Rerun the entire workflow'
    if (
      await confirm({
        title: title + '?',
        body:
          'GitHub Actions will start another run at ' +
          short(pr.head) +
          ' in ' +
          pr.repo +
          '. This can consume Actions minutes.',
        confirm: 'Rerun',
      })
    ) {
      void write({
        type: 'rerun',
        head: pr.head,
        runId: c.runId,
        jobId: what === 'job' ? c.jobId : undefined,
        failedOnly: what === 'failed',
      })
    }
  }
  return (
    <div className="sheet check">
      <div className="check-head">
        <button type="button" className="check-open" onClick={() => set(!show)} aria-expanded={show}>
          {show ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <CI value={c.status} size={17} />
          <div className="grow">
            <strong className="ellipsis">{c.name}</strong>
            <div className="sub ellipsis">
              {c.app}
              {c.annotationCount > 0 && ' · ' + c.annotationCount + ' annotations'}
            </div>
          </div>
          <span className={'badge ' + state}>{c.status.replaceAll('_', ' ')}</span>
          <span className="sub time" title={c.started ? fullDate(c.started) : ''}>
            {runtime(c)}
          </span>
        </button>
        {c.url && (
          <IconBtn
            label="Open check details"
            icon={ExternalLink}
            size={14}
            onClick={() => {
              if (c.url) {
                browse(c.url)
              }
            }}
          />
        )}
        <IconBtn
          label={'Ask ' + agentName + ' about this check'}
          icon={PanelRight}
          size={15}
          onClick={() =>
            ask({
              label: c.name,
              text:
                'Look into the ' +
                c.name +
                ' check at ' +
                pr.head +
                '. Status ' +
                c.status +
                '. ' +
                (c.jobId ? 'The GitHub Actions job ID is ' + c.jobId + '.' : ''),
            })
          }
        />
        {pr.canMerge && c.runId && pr.state === 'open' && (
          <Menu
            label="Rerun options"
            trigger={pending ? <Spinner /> : <RotateCcw size={14} />}
            disabled={pending || state === 'wait' || !!newer}
          >
            {c.jobId && (
              <MenuItem icon={Play} onClick={() => void rerun('job')}>
                Rerun job
              </MenuItem>
            )}
            {state === 'fail' && (
              <MenuItem icon={RotateCcw} onClick={() => void rerun('failed')}>
                Rerun failed jobs
              </MenuItem>
            )}
            <MenuItem icon={RefreshCw} onClick={() => void rerun('all')}>
              Rerun workflow
            </MenuItem>
          </Menu>
        )}
      </div>
      {show && (
        <div className="check-content stack">
          {c.summary ? <Markdown text={c.summary} /> : <p className="sub">No summary reported.</p>}
          {c.url && (
            <Link url={c.url} icon>
              Open check details
            </Link>
          )}
          {tags.error && <Failure compact error={tags.error} retry={() => tags.refetch()} />}
          {tags.isFetching && <Loading label="Loading annotations…" />}
          {tags.data?.map((a, i) => (
            <div key={i} className="box">
              <button
                type="button"
                className="link"
                onClick={() =>
                  go({ path: a.path, line: a.end || a.line, startLine: a.line, side: 'RIGHT' })
                }
              >
                <FileCode2 size={13} />
                {a.path} · L{a.line}
              </button>
              <h4>{a.title || a.level}</h4>
              <pre>{a.message}</pre>
            </div>
          ))}
          {logAvailable && (
            <div>
              <button type="button" className="btn sm" onClick={() => showLogs(!logs)}>
                <ScrollText size={14} />
                {logs ? 'Hide log' : 'View job log'}
              </button>
            </div>
          )}
          {logs && logAvailable && c.jobId && <JobLog id={c.jobId} name={c.name} />}
        </div>
      )}
    </div>
  )
}
export function Checks() {
  const { profile } = useApp()
  const { pr, checks } = useReview()
  const [filter, choose] = useState('all')
  const order = ['fail', 'wait', 'pass', 'skip', 'none']
  const all = (checks.data?.checks || [])
    .slice()
    .sort((a, b) => order.indexOf(checkState(a.status)) - order.indexOf(checkState(b.status)))
  const selected = all.filter((c) => filter === 'all' || checkState(c.status) === filter)
  return (
    <section className="page-scroll">
      <div className="timeline checks-list">
        <div className="spaced">
          <div className="row">
            <h2>Checks</h2>
            <code className="sub">{short(pr.head)}</code>
            <IconBtn
              label="Refresh checks"
              icon={RefreshCw}
              disabled={checks.isFetching}
              onClick={() => void checks.refetch()}
            />
          </div>
          <Link url={urlFor(pr, profile.host) + '/checks'} icon>
            Open on GitHub
          </Link>
        </div>
        {!!all.length && (
          <div className="row">
            <div className="segment">
              {(
                [
                  ['all', 'All'],
                  ['fail', 'Failed'],
                  ['wait', 'Pending'],
                  ['pass', 'Passed'],
                  ['skip', 'Skipped'],
                ] as const
              ).map(([value, n]) => (
                <button
                  type="button"
                  key={value}
                  className={clsx(filter === value && 'selected')}
                  onClick={() => choose(value)}
                >
                  {n}{' '}
                  {value === 'all'
                    ? all.length
                    : all.filter((c) => checkState(c.status) === value).length}
                </button>
              ))}
            </div>
          </div>
        )}
        {checks.error && <Failure compact error={checks.error} retry={() => checks.refetch()} />}
        {checks.data?.warnings.map((w) => (
          <div key={w} className="notice">
            <AlertCircle size={15} />
            {w}
          </div>
        ))}
        {checks.isPending ? (
          <Loading label="Loading checks…" />
        ) : !selected.length && !checks.error ? (
          <Empty
            icon={ListChecks}
            title={all.length ? 'No matching checks' : 'No checks reported'}
            detail={
              all.length
                ? 'Choose another status to see more.'
                : 'GitHub has no check results for this commit.'
            }
          />
        ) : (
          selected.map((c) => <CheckRow key={c.id} check={c} />)
        )}
      </div>
    </section>
  )
}
