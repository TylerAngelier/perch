import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Check, RefreshCw } from 'lucide-react'
import { parseHost, publicHost } from '../shared/host'
import { Spinner } from './components'
import { call, err } from './api'

type Props = {
  current?: string
  retry?: () => void
  busy?: boolean
  error?: string
}

export function HostPicker({ current, retry, busy, error }: Props) {
  const hosts = useQuery({ queryKey: ['hosts'], queryFn: () => call('hosts', undefined) })
  const active = current || hosts.data?.selected || publicHost
  const [input, setInput] = useState<string>()
  const [failed, setError] = useState('')
  const [switching, setSwitching] = useState(false)
  const value = input ?? active
  const host = parseHost(value)
  const listed = [...new Set([...(hosts.data?.available || []), publicHost])].filter((h) => h !== active)
  const pending = switching || busy
  const selected = host === active
  function change(s: string) {
    setInput(s)
    setError('')
  }
  async function connect() {
    if (!host || pending) {
      return
    }
    if (selected && retry) {
      retry()
      return
    }
    setSwitching(true)
    setError('')
    try {
      await call('switchHost', host)
    } catch (error_) {
      setError(err(error_))
    } finally {
      setSwitching(false)
    }
  }
  const reason = failed || (selected ? error : '')
  return (
    <form
      className="host-picker"
      onSubmit={(e) => {
        e.preventDefault()
        void connect()
      }}
    >
      <label htmlFor="github-host">GitHub host</label>
      <div className="row">
        <input
          id="github-host"
          className="input grow min0"
          placeholder="github.example.com"
          value={value}
          autoCapitalize="off"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => change(e.target.value)}
          disabled={pending}
        />
        <button type="submit" className="btn primary" disabled={pending || !host || (selected && !retry)}>
          {pending ? (
            <Spinner size={15} />
          ) : selected && retry ? (
            <RefreshCw size={14} />
          ) : (
            <ArrowRight size={14} />
          )}
          {current ? 'Switch host' : selected ? 'Reconnect' : 'Connect'}
        </button>
      </div>
      {!!listed.length && (
        <div className="row host-choices">
          {listed.map((h) => (
            <button type="button" key={h} className="btn sm" disabled={pending} onClick={() => change(h)}>
              {h === host && <Check size={12} />}
              <span className="ellipsis">{h}</span>
            </button>
          ))}
        </div>
      )}
      {!host && value.trim() && (
        <small className="danger">Enter the domain only, such as github.example.com.</small>
      )}
      {reason && (
        <div className="danger sub break" role="alert">
          {reason}
        </div>
      )}
      {host && (!current || !selected) && (reason || !hosts.data?.available.includes(host)) && (
        <div className="sub">
          Sign in to this host with GitHub CLI before connecting.
          <code className="host-sample">gh auth login --hostname {host}</code>
        </div>
      )}
    </form>
  )
}
