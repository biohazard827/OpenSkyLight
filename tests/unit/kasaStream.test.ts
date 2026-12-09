import { describe, expect, it } from 'vitest'
import { ChunkedDecoder, KasaPartParser, buildKasaUrl, kasaAuthHeader, parseKasaUrl } from '../../src/main/services/kasaStream'

function part(type: string, body: Buffer): Buffer {
  const head = `--data-boundary--\r\nContent-Type: ${type}\r\nContent-Length: ${body.length}\r\nX-Timestamp: 1.0\r\n\r\n`
  return Buffer.concat([Buffer.from(head), body, Buffer.from('\r\n')])
}

describe('kasa auth and url', () => {
  it('sends email with the base64 of the password', () => {
    const header = kasaAuthHeader('a@b.com', 'secret1')
    expect(Buffer.from(header.slice(6), 'base64').toString()).toBe('a@b.com:c2VjcmV0MQ==')
  })

  it('round-trips credentials with special characters', () => {
    const target = parseKasaUrl(buildKasaUrl('192.168.1.5', 'a+b@x.com', 'p@ss/w:rd#1!'))
    expect(target).toEqual({ host: '192.168.1.5', port: 19443, email: 'a+b@x.com', password: 'p@ss/w:rd#1!' })
  })

  it('rejects non-kasa and incomplete urls', () => {
    expect(parseKasaUrl('rtsp://u:p@h/x')).toBeNull()
    expect(parseKasaUrl('kasa://192.168.1.5')).toBeNull()
  })
})

describe('ChunkedDecoder', () => {
  it('decodes chunks split at arbitrary points', () => {
    const payload = Buffer.from('hello world, this is a chunked body')
    const wire = Buffer.concat([
      Buffer.from('10\r\n'), payload.subarray(0, 16), Buffer.from('\r\n'),
      Buffer.from('13\r\n'), payload.subarray(16), Buffer.from('\r\n')
    ])
    const dec = new ChunkedDecoder()
    const out: Buffer[] = []
    for (let i = 0; i < wire.length; i += 3) out.push(...dec.push(wire.subarray(i, i + 3)))
    expect(Buffer.concat(out).equals(payload)).toBe(true)
  })
})

describe('KasaPartParser', () => {
  const video = Buffer.from([0, 0, 0, 1, 0x67, 1, 2, 3])
  const audio = Buffer.from([9, 9])

  it('extracts parts even when the stream is split at arbitrary points', () => {
    const data = Buffer.concat([part('video/x-h264', video), part('audio/g711u', audio), part('video/x-h264', video)])
    const parser = new KasaPartParser()
    const out = []
    for (let i = 0; i < data.length; i += 7) out.push(...parser.push(data.subarray(i, i + 7)))
    expect(out.map((p) => p.contentType)).toEqual(['video/x-h264', 'audio/g711u', 'video/x-h264'])
    expect(out[0].body.equals(video)).toBe(true)
    expect(out[1].body.equals(audio)).toBe(true)
  })

  it('throws on a non-multipart body', () => {
    expect(() => new KasaPartParser().push(Buffer.from('HTTP ERROR 503\r\n\r\n'))).toThrow()
  })
})
