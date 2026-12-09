import tls from 'node:tls'

/**
 * TP-Link Kasa cameras (KC4xx/EC7x…) serve live video on https://<ip>:19443/https/stream/mixed
 * as multipart/x-mixed-replace: each part is one H.264 (Annex-B) frame or a G.711 audio chunk.
 * Auth is HTTP Basic with the Kasa account email and the BASE64 of the account password.
 * The cert is self-signed, so verification is skipped (LAN device addressed by IP).
 */

export const KASA_PORT = 19443
const KASA_PATH = '/https/stream/mixed'
const MAX_PART_BYTES = 8 * 1024 * 1024
const MAX_HEADER_BYTES = 16 * 1024

export interface KasaTarget {
  host: string
  port: number
  email: string
  password: string
}

export function parseKasaUrl(url: string): KasaTarget | null {
  if (!/^kasa:\/\//i.test(url)) return null
  try {
    const u = new URL(url)
    if (!u.hostname || !u.username) return null
    return {
      host: u.hostname,
      port: u.port ? Number(u.port) : KASA_PORT,
      email: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password)
    }
  } catch {
    return null
  }
}

export function buildKasaUrl(host: string, email: string, password: string): string {
  return `kasa://${encodeURIComponent(email)}:${encodeURIComponent(password)}@${host.trim()}`
}

export function kasaAuthHeader(email: string, password: string): string {
  const pw = Buffer.from(password, 'utf8').toString('base64')
  return 'Basic ' + Buffer.from(`${email}:${pw}`, 'utf8').toString('base64')
}

export interface KasaPart {
  contentType: string
  body: Buffer
}

/** Incremental parser for the `--data-boundary--` multipart body. */
export class KasaPartParser {
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): KasaPart[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const parts: KasaPart[] = []
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n')
      if (headerEnd === -1) {
        if (this.buf.length > MAX_HEADER_BYTES) throw new Error('Unexpected data from camera')
        break
      }
      const headers = this.buf.subarray(0, headerEnd).toString('latin1')
      const length = /content-length:\s*(\d+)/i.exec(headers)
      if (!length) throw new Error('Unexpected data from camera')
      const size = Number(length[1])
      if (size > MAX_PART_BYTES) throw new Error('Camera frame too large')
      const bodyStart = headerEnd + 4
      if (this.buf.length < bodyStart + size) break
      const contentType = /content-type:\s*([^\r\n;]+)/i.exec(headers)?.[1].trim().toLowerCase() ?? ''
      parts.push({ contentType, body: this.buf.subarray(bodyStart, bodyStart + size) })
      this.buf = this.buf.subarray(bodyStart + size)
    }
    return parts
  }
}

export interface KasaConnection {
  close(): void
}

/** Streaming HTTP chunked-transfer decoder (the camera chunk-encodes even HTTP/1.0 responses). */
export class ChunkedDecoder {
  private buf: Buffer = Buffer.alloc(0)
  private remaining = 0 // payload bytes left in the current chunk
  private skipCrlf = false

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const out: Buffer[] = []
    for (;;) {
      if (this.remaining > 0) {
        if (this.buf.length === 0) break
        const take = Math.min(this.remaining, this.buf.length)
        out.push(this.buf.subarray(0, take))
        this.buf = this.buf.subarray(take)
        this.remaining -= take
        if (this.remaining === 0) this.skipCrlf = true
        continue
      }
      if (this.skipCrlf) {
        if (this.buf.length < 2) break
        this.buf = this.buf.subarray(2)
        this.skipCrlf = false
      }
      const eol = this.buf.indexOf('\r\n')
      if (eol === -1) {
        if (this.buf.length > 32) throw new Error('Unexpected data from camera')
        break
      }
      const size = parseInt(this.buf.subarray(0, eol).toString('latin1').split(';')[0], 16)
      if (!Number.isFinite(size) || size < 0) throw new Error('Unexpected data from camera')
      this.buf = this.buf.subarray(eol + 2)
      if (size === 0) break
      this.remaining = size
    }
    return out
  }
}

/**
 * Opens the camera stream and calls onVideo for every H.264 frame. HTTP/1.0 is
 * requested so the response isn't chunk-encoded. onClose fires once, with an
 * error message when the stream ended abnormally.
 */
export function connectKasa(
  target: KasaTarget,
  onVideo: (frame: Buffer) => void,
  onClose: (error: string | null) => void
): KasaConnection {
  let done = false
  let headerDone = false
  let head = Buffer.alloc(0)
  let chunked: ChunkedDecoder | null = null
  let bodyChecked = false
  const parser = new KasaPartParser()
  const socket = tls.connect({ host: target.host, port: target.port, rejectUnauthorized: false })
  socket.setTimeout(15_000)

  const finish = (error: string | null): void => {
    if (done) return
    done = true
    socket.destroy()
    onClose(error)
  }

  socket.on('secureConnect', () => {
    socket.write(
      `GET ${KASA_PATH} HTTP/1.0\r\nHost: ${target.host}:${target.port}\r\n` +
        `Authorization: ${kasaAuthHeader(target.email, target.password)}\r\n\r\n`
    )
  })
  socket.on('timeout', () => finish('Camera stopped responding'))
  socket.on('error', (err) => finish(err.message))
  socket.on('close', () => finish('Camera closed the connection'))
  socket.on('data', (chunk: Buffer) => {
    try {
      let data = chunk
      if (!headerDone) {
        head = Buffer.concat([head, chunk])
        const end = head.indexOf('\r\n\r\n')
        if (end === -1) {
          if (head.length > MAX_HEADER_BYTES) finish('Unexpected response from camera')
          return
        }
        const status = /^HTTP\/\d\.\d (\d{3})/.exec(head.subarray(0, end).toString('latin1'))
        if (status?.[1] === '401') return finish('Kasa rejected the email or password')
        if (status?.[1] !== '200') return finish(`Camera returned HTTP ${status?.[1] ?? '?'}`)
        headerDone = true
        data = head.subarray(end + 4)
        socket.setTimeout(15_000)
      }
      if (!bodyChecked) {
        if (data.length === 0) return
        bodyChecked = true
        if (data.subarray(0, 2).toString('latin1') !== '--') chunked = new ChunkedDecoder()
      }
      const pieces = chunked ? chunked.push(data) : [data]
      for (const piece of pieces) {
        for (const part of parser.push(piece)) {
          if (part.contentType === 'video/x-h264') onVideo(part.body)
        }
      }
    } catch (err) {
      finish((err as Error).message)
    }
  })

  return { close: () => finish(null) }
}
