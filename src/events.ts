export function unsupported(api: string, detail = "is not available in a browser tab") {
  return Object.assign(new Error(`RMGVM: ${api} ${detail}`), { code: "ERR_RMGVM_UNSUPPORTED" })
}

type Listener = (...args: unknown[]) => void

interface Registration {
  listener: Listener
  once: boolean
  fired?: boolean
}

export type EventApi<T> = T & {
  on(name: string, listener: unknown): EventApi<T>
  once(name: string, listener: unknown): EventApi<T>
  removeListener(name: string, listener: unknown): EventApi<T>
  removeAllListeners(name?: string): EventApi<T>
}

function isListener(value: unknown): value is Listener {
  return typeof value === "function"
}

export function events<T extends object>(
  label: string,
  supported: readonly string[],
  target: T,
  started?: (name: string) => void
) {
  const listeners = new Map<string, Registration[]>()

  function add(name: string, listener: unknown, once: boolean) {
    if (!supported.includes(name)) throw unsupported(`${label} event '${name}'`)
    if (!isListener(listener)) throw new TypeError(`${label} event listener must be a function`)
    listeners.set(name, [...(listeners.get(name) ?? []), { listener, once }])
    started?.(name)
    return api
  }

  function remove(name: string, item: Registration) {
    const active = listeners.get(name)
    if (active)
      listeners.set(
        name,
        active.filter((entry) => entry !== item)
      )
  }

  const api: EventApi<T> = Object.assign(target, {
    on: (name: string, listener: unknown) => add(name, listener, false),
    once: (name: string, listener: unknown) => add(name, listener, true),
    removeListener(name: string, listener: unknown) {
      const item = listeners
        .get(name)
        ?.slice()
        .reverse()
        .find((entry) => entry.listener === listener)
      if (item) remove(name, item)
      return api
    },
    removeAllListeners(name?: string) {
      if (name === undefined) listeners.clear()
      else listeners.delete(name)
      return api
    }
  })

  return {
    api,
    emit(name: string, ...args: unknown[]) {
      const current = listeners.get(name)
      if (!current?.length) return false
      for (const item of current) {
        if (item.once) {
          if (item.fired) continue
          item.fired = true
          remove(name, item)
        }
        item.listener.apply(api, args)
      }
      return true
    }
  }
}
