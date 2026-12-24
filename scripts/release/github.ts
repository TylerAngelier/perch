import type { Release, verifiedAssets } from './plan.ts'

const repository = 'TylerAngelier/perch'
const base = 'repos/' + repository
const repo = 'github.com/' + repository
type GitHub = (args: Array<string>) => string
type Assets = ReturnType<typeof verifiedAssets>

function api(gh: GitHub, path: string, query: string, ...args: Array<string>) {
  return gh(['api', '--hostname', 'github.com', base + path, ...args, '--jq', query]).trim()
}

// Never interpret a 404, failed login or network error as a free tag.
export function preflight(gh: GitHub, { sha, tag }: Release) {
  if (api(gh, '', '[.full_name,.private] | @tsv') !== repository + '\tfalse') {
    throw new Error('Publishing requires the public ' + repository + ' repository.')
  }
  if (api(gh, '/commits/' + sha, '.sha') !== sha) {
    throw new Error('GitHub did not confirm the exact commit.')
  }
  const tags = api(gh, '/git/matching-refs/tags/' + tag, '.[].ref', '--paginate')
  const releases = api(gh, '/releases', '.[].tag_name', '--paginate')
  if (tags.split('\n').includes('refs/tags/' + tag) || releases.split('\n').includes(tag)) {
    throw new Error(tag + ' already has a tag, draft or release. Commit a new package version first.')
  }
}

function verifyRelease(gh: GitHub, path: string, plan: Release, assets: Assets, draft: boolean) {
  const actual = api(
    gh,
    path,
    '[.tag_name,.target_commitish,.draft, (.assets | sort_by(.name) | .[] | .name,.digest)] | @tsv',
  )
  const expected = [
    plan.tag,
    plan.sha,
    String(draft),
    ...assets.flatMap(({ name, sha256 }) => [name, 'sha256:' + sha256]),
  ].join('\t')
  if (actual !== expected) {
    throw new Error('Unexpected release target, status or GitHub asset digest. Inspect ' + plan.tag + '.')
  }
}

export function publishRelease(gh: GitHub, plan: Release, assets: Assets) {
  // Recheck after the build. A version may have been taken while ready ran.
  preflight(gh, plan)
  const { tag, sha, version } = plan
  gh([
    'release',
    'create',
    tag,
    ...assets.map((asset) => asset.path),
    '--repo',
    repo,
    '--draft',
    '--target',
    sha,
    '--title',
    'Perch ' + version,
    '--generate-notes',
    '--notes',
    'Apple silicon · ad hoc signed. Verify the ZIP with the included SHA-256 file.',
  ])
  const id = api(gh, '/releases', '.[] | select(.tag_name == "' + tag + '") | .id', '--paginate')
  if (!/^[1-9]\d*$/.test(id)) {
    throw new Error('Could not identify exactly one draft for ' + tag + '.')
  }
  const path = '/releases/' + id
  verifyRelease(gh, path, plan, assets, true)
  // Create, never move, a lightweight tag. If somebody claimed it during
  // the upload, GitHub refuses creation and the release remains a draft.
  const created = api(
    gh,
    '/git/refs',
    '.object.sha',
    '--method',
    'POST',
    '-f',
    'ref=refs/tags/' + tag,
    '-f',
    'sha=' + sha,
  )
  if (created !== sha) {
    throw new Error('Could not confirm the tag at the selected commit.')
  }
  api(gh, path, '.id', '--method', 'PATCH', '-F', 'draft=false')
  verifyRelease(gh, path, plan, assets, false)
  if (api(gh, '/git/ref/tags/' + tag, '.object.sha') !== sha) {
    throw new Error('Published tag does not match the selected commit. Inspect ' + tag + '.')
  }
  return 'https://' + repo + '/releases/tag/' + tag
}
