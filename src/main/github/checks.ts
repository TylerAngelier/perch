import { stripVTControlCharacters } from 'node:util'
import { decode, annotationRow, checkRun, statusRow } from './responses'
import type { Annotation, Check, CheckResult, Ref } from '../../shared/domain'
import type { GitHubHTTP } from './http'
import { repoPath } from './http'
import { redact, message } from '../system'
export async function checks(api: GitHubHTTP, ref: Ref, head: string): Promise<CheckResult> {
  const endpoint = repoPath(ref) + '/commits/' + head
  const [runs, status] = await Promise.allSettled([
    api
      .pages(endpoint + '/check-runs', 'check_runs', 1000)
      .then((data) => decode(checkRun.array(), data, 'check runs')),
    api
      .pages(endpoint + '/status', 'statuses', 500)
      .then((data) => decode(statusRow.array(), data, 'commit status')),
  ])
  const checks: Array<Check> = [],
    warnings: Array<string> = []
  if (runs.status === 'fulfilled') {
    for (const r of runs.value) {
      const action =
        r.app?.slug === 'github-actions' ? r.html_url?.match(/\/actions\/runs\/(\d+)\/job\/(\d+)/) : null
      checks.push({
        id: String(r.id),
        name: r.name,
        status: r.conclusion || r.status || 'unknown',
        url: r.details_url || r.html_url || null,
        started: r.started_at ?? undefined,
        ended: r.completed_at ?? undefined,
        summary: [r.output?.title, r.output?.summary, r.output?.text]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 60_000),
        annotationCount: r.output?.annotations_count || 0,
        runId: action ? Number(action[1]) : undefined,
        jobId: action ? Number(action[2]) : undefined,
        app: r.app?.name || 'Checks',
      })
    }
  } else {
    warnings.push('Check runs · ' + message(runs.reason))
  }
  if (status.status === 'fulfilled') {
    const seen = new Set()
    for (const s of status.value) {
      if (seen.has(s.context)) {
        continue
      }
      seen.add(s.context)
      checks.push({
        id: 'status-' + s.id,
        name: s.context,
        status: s.state,
        url: s.target_url ?? null,
        started: s.created_at,
        ended: s.updated_at,
        app: s.creator?.login || 'Status',
        summary: s.description ?? undefined,
        annotationCount: 0,
      })
    }
  } else {
    warnings.push('Commit status · ' + message(status.reason))
  }
  return { checks, warnings }
}
export async function annotations(
  api: GitHubHTTP,
  ref: Ref,
  checkId: number,
): Promise<Array<Annotation>> {
  const rows = await api.pages(repoPath(ref) + '/check-runs/' + checkId + '/annotations', undefined, 1000)
  return decode(annotationRow.array(), rows, 'annotations').map((a) => ({
    path: a.path,
    line: a.start_line,
    end: a.end_line,
    level: a.annotation_level,
    title: a.title || '',
    message: a.message,
  }))
}
export async function jobLog(api: GitHubHTTP, ref: Ref, id: number) {
  const logs = await api.bytes(repoPath(ref) + '/actions/jobs/' + id + '/logs', {
    max: 20 * 1024 * 1024,
  })
  const text = stripVTControlCharacters(logs.toString('utf8'))
  return redact((text.length > 1e6 ? 'Showing the last 1 MB of the log.\n' : '') + text.slice(-1e6))
}
