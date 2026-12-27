import { inChatGPT } from '../surface'
import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Clock3,
  GitCommitHorizontal,
  MessageCircle,
  CircleCheck,
  ListChecks,
  UserRoundCheck,
} from 'lucide-react'
import { Dialog, IconBtn } from '../components'
import {
  alertKinds,
  eventLabels,
  events,
  notifyLabels,
  sectionTitle,
} from '../../shared/contracts/triage'
import type { WorkItem, Snooze, TriagePreferences } from '../../shared/contracts/triage'
import { useApp } from '../core'

const icons = {
  commit: GitCommitHorizontal,
  reply: MessageCircle,
  complete: ListChecks,
  success: CircleCheck,
  approval: UserRoundCheck,
}
function morning(days: number) {
  const d = new Date()
  d.setDate(d.getDate() + days)
  d.setHours(9, 0, 0, 0)
  return d.valueOf()
}
function localTime(t: number) {
  return new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
export function SnoozeDialog({
  item,
  close,
  choose,
}: {
  item: WorkItem
  close: () => void
  choose: (s: Snooze) => void
}) {
  const [time, setTime] = useState(() => localTime(morning(1)))
  const [error, setError] = useState(false)
  const [opened] = useState(() => Date.now())
  const [presets] = useState<Array<[string, number]>>(() => [
    ['In one hour', Date.now() + 3_600_000],
    ['Tomorrow', morning(1)],
    ['Next Monday', morning(7 - ((new Date().getDay() + 6) % 7))],
  ])
  const submit = () => {
    const until = new Date(time).valueOf()
    if (!Number.isFinite(until) || until <= Date.now() || localTime(until) !== time) {
      setError(true)
      return
    }
    choose({ until })
  }
  return (
    <Dialog
      title={'Snooze #' + item.number}
      subtitle={item.title}
      width={500}
      close={close}
      className="snooze-dialog"
    >
      <div className="snooze-grid">
        <div>
          <h4>Until a time</h4>
          {presets.map(([label, until], i) => (
            <button key={label} type="button" className="row" onClick={() => choose({ until })}>
              {i === 0 ? <Clock3 size={15} /> : <CalendarDays size={15} />} {label}
              <span className="grow" />
              <small>
                {new Date(until).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
              </small>
            </button>
          ))}
        </div>
        <div>
          <h4>Until something changes</h4>
          {events.map((e) => {
            const Icon = icons[e]
            return (
              <button key={e} type="button" className="row" onClick={() => choose({ event: e })}>
                <Icon size={15} />
                {eventLabels[e]}
              </button>
            )
          })}
        </div>
      </div>
      <form
        className="row snooze-custom"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label htmlFor="wake-time">Custom</label>
        <input
          className="grow"
          type="datetime-local"
          id="wake-time"
          min={localTime(opened)}
          value={time}
          onChange={(e) => {
            setError(false)
            setTime(e.target.value)
          }}
          required
        />
        <button type="submit" className="btn primary">
          Snooze
        </button>
      </form>
      {error && (
        <p className="warn" role="alert">
          Choose a future date and time on this Mac.
        </p>
      )}
    </Dialog>
  )
}

function toggle<T>(values: Array<T>, value: T) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value]
}

export function InboxOptions({ close }: { close: () => void }) {
  const { prefs, save } = useApp()
  const [config, change] = useState<TriagePreferences>(prefs.triage)
  const [alerts, select] = useState(false)
  const move = (index: number, by: number) => {
    const order = config.order.slice()
    const [removed] = order.splice(index, 1)
    if (removed) {
      order.splice(index + by, 0, removed)
      change({ ...config, order })
    }
  }
  return (
    <Dialog
      title="Inbox settings"
      width={460}
      close={close}
      className="triage-preferences"
      footer={
        <>
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          <button
            className="btn primary"
            type="button"
            onClick={() => {
              save({ triage: config })
              close()
            }}
          >
            Save settings
          </button>
        </>
      }
    >
      {!inChatGPT && (
        <div className="segment">
          <button
            type="button"
            className={!alerts ? 'selected' : ''}
            aria-pressed={!alerts}
            onClick={() => select(false)}
          >
            Sections
          </button>
          <button
            type="button"
            className={alerts ? 'selected' : ''}
            aria-pressed={alerts}
            onClick={() => select(true)}
          >
            Notifications
          </button>
        </div>
      )}
      {alerts ? (
        <>
          <label className="row">
            <input
              type="checkbox"
              checked={config.badge}
              onChange={() => change({ ...config, badge: !config.badge })}
            />
            Show actionable count in the Dock
          </label>
          <p className="sub">Notify me on this Mac when Perch is in the background.</p>
          {alertKinds.map((id) => (
            <label className="row" key={id}>
              <input
                type="checkbox"
                checked={config.alerts.includes(id)}
                onChange={() => change({ ...config, alerts: toggle(config.alerts, id) })}
              />
              {notifyLabels[id]}
            </label>
          ))}
        </>
      ) : (
        <>
          <p className="sub">Choose which sections to show and set their order.</p>
          {config.order.map((section, index) => (
            <div className="row triage-option" key={section}>
              <label className="row grow">
                <input
                  type="checkbox"
                  checked={!config.hidden.includes(section)}
                  disabled={
                    config.hidden.length === config.order.length - 1 && !config.hidden.includes(section)
                  }
                  onChange={() => change({ ...config, hidden: toggle(config.hidden, section) })}
                />
                {sectionTitle[section]}
              </label>
              <IconBtn
                label={'Move ' + sectionTitle[section] + ' up'}
                disabled={index === 0}
                icon={ArrowUp}
                onClick={() => move(index, -1)}
              />
              <IconBtn
                label={'Move ' + sectionTitle[section] + ' down'}
                disabled={index === config.order.length - 1}
                icon={ArrowDown}
                onClick={() => move(index, 1)}
              />
            </div>
          ))}
        </>
      )}
    </Dialog>
  )
}
