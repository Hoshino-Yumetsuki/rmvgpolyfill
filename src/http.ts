import { events, unsupported, type EventApi } from "./events.ts"

interface RequestOptions {
  protocol?: string
  hostname?: string
  host?: string
  port?: string | number
  path?: string
  headers?: HeadersInit
}

type Request = EventApi<{
  abort(): void
  destroy(): Request
}>

type IncomingMessage = EventApi<{
  statusCode: number
  statusMessage: string
  headers: Record<string, string>
  setEncoding(encoding: string): IncomingMessage
  resume(): IncomingMessage
}>

export function createHttp(base: string) {
  function get(
    input: string | URL | RequestOptions,
    callback?: (res: IncomingMessage) => void
  ): Request {
    let url: URL
    let headers: HeadersInit | undefined
    if (typeof input === "string" || input instanceof URL) {
      url = new URL(input, base)
    } else {
      const {
        protocol = "http:",
        hostname,
        host,
        port,
        path: requestPath = "/",
        headers: requestHeaders,
        ...options
      } = input
      const unsupportedOptions = Object.keys(options)
      if (unsupportedOptions.length) {
        throw unsupported("http.get options", `do not support ${unsupportedOptions.join(", ")}`)
      }
      headers = requestHeaders
      url = new URL(`${protocol}//${hostname ?? host ?? "localhost"}`)
      if (port != null) url.port = String(port)
      if (!requestPath.startsWith("/")) throw new TypeError("http.get path must start with /")
      // Assign to the established origin, even if the path starts with two slashes.
      url = new URL(url.origin + requestPath)
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw unsupported("http.get", `cannot use the ${url.protocol} protocol`)
    }

    const controller = new AbortController()
    const request = events("http.get request", ["response", "error", "abort"], {
      abort() {
        if (controller.signal.aborted) return
        controller.abort()
        request.emit("abort")
      },
      destroy(): Request {
        request.api.abort()
        return request.api
      }
    })
    if (callback !== undefined) request.api.once("response", callback)

    function reportError(error: unknown) {
      if (!controller.signal.aborted && !request.emit("error", error)) {
        queueMicrotask(() => {
          throw error
        })
      }
    }

    fetch(url, { headers, signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return
      let decoder: TextDecoder | undefined
      let reading = false
      const incoming = events(
        "http.get response",
        ["data", "end", "error"],
        {
          statusCode: response.status,
          statusMessage: response.statusText,
          headers: Object.fromEntries(response.headers),
          setEncoding(encoding: string): IncomingMessage {
            decoder = new TextDecoder(encoding)
            return incoming.api
          },
          resume
        },
        (name) => {
          if (name === "data") resume()
        }
      )

      async function pump() {
        const reader = response.body?.getReader()
        if (reader) {
          try {
            while (!controller.signal.aborted) {
              const { done, value } = await reader.read()
              if (done || controller.signal.aborted) break
              const chunk = decoder ? decoder.decode(value, { stream: true }) : value
              if (chunk.length) incoming.emit("data", chunk)
            }
          } finally {
            reader.releaseLock()
          }
        }
        if (controller.signal.aborted) return
        const tail = decoder?.decode()
        if (tail) incoming.emit("data", tail)
        incoming.emit("end")
      }

      function resume(): IncomingMessage {
        if (!reading) {
          reading = true
          Promise.resolve()
            .then(pump)
            .catch((error: unknown) => {
              if (!controller.signal.aborted && !incoming.emit("error", error)) reportError(error)
            })
        }
        return incoming.api
      }
      if (!request.emit("response", incoming.api)) resume()
    }, reportError)
    return request.api
  }
  return { get }
}
