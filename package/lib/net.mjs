/**
 * The network and archive plumbing behind the update card.
 *
 * A DSH install can reach GitHub in three ways, in this order of preference:
 * a direct connection, the system's HTTP proxy (environment variables first, then
 * the Windows Internet Settings the GUI writes), and a GitHub mirror prefix.
 * Nothing here is specific to this plugin: it fetches bytes and unpacks a zip or
 * a tarball without adding a dependency.
 */

import http from 'node:http'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { gunzipSync, inflateRawSync } from 'node:zlib'

/** A short timeout keeps a blocked direct attempt from stalling the proxy fallback. */
const ATTEMPT_TIMEOUT_MS = 12000
const MAX_REDIRECTS = 6
const DEFAULT_MAX_BYTES = 128 * 1024 * 1024

/**
 * The system HTTP proxy, if one is configured.
 *
 * Environment variables win because that is what shells and most tools agree
 * on; on Windows a proxy set only in Settings → Network reaches us through the
 * registry instead. A proxy switched off in the GUI keeps its old server string,
 * so ProxyEnable is read, not just ProxyServer.
 *
 * @returns {string | undefined} an http:// URL, or undefined for a direct connection.
 */
export function detectProxy(env = process.env) {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const value = env[key]
    if (typeof value !== 'string' || value.trim() === '') continue
    // This client speaks HTTP CONNECT only; a socks URL would look like a
    // working proxy and then fail every request, so it is not a candidate.
    if (/^socks/i.test(value.trim())) continue
    return normalizeProxy(value.trim())
  }
  if (process.platform !== 'win32') return undefined
  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    const enabled = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], { encoding: 'utf8', windowsHide: true })
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enabled)) return undefined
    const server = execFileSync('reg', ['query', key, '/v', 'ProxyServer'], { encoding: 'utf8', windowsHide: true })
    const match = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(server)
    if (!match) return undefined
    // "host:port" or "http=host:port;https=host:port"; the https entry wins.
    const raw = match[1].trim()
    const perScheme = /(?:^|;)\s*https=([^;]+)/i.exec(raw)
    const chosen = perScheme ? perScheme[1].trim() : raw.split(';')[0].trim()
    return chosen === '' ? undefined : normalizeProxy(chosen)
  } catch {
    return undefined
  }
}

function normalizeProxy(value) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'http://' + value
}

/**
 * One HTTP(S) GET, answering the body and the final URL after redirects.
 *
 * A non-2xx/3xx answer is an error whose `status` says which: "GitHub says there is
 * no such tag" (404) and "nothing answered" (no status at all) are different
 * sentences for the user, and carrying the status is how they stay tellable apart.
 */
function getOnce(url, { proxy, timeoutMs, headers = {}, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const isHttps = target.protocol === 'https:'
    if (!isHttps && target.protocol !== 'http:') {
      reject(new Error('unsupported protocol: ' + target.protocol))
      return
    }
    const requestHeaders = Object.assign({ 'user-agent': 'dsh-adg-compact-updater' }, headers, { host: target.host })
    const start = (socket) => {
      const options = {
        method: 'GET',
        host: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        path: target.pathname + target.search,
        headers: requestHeaders,
      }
      if (isHttps) options.servername = target.hostname
      if (socket) {
        options.socket = socket
        options.agent = false
      }
      const request = (isHttps ? https : http).request(options, (response) => {
        const status = response.statusCode || 0
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume()
          resolve({ redirect: new URL(response.headers.location, target).href })
          return
        }
        if (status < 200 || status >= 300) {
          response.resume()
          const failed = new Error('HTTP ' + status + ' from ' + target.host + target.pathname)
          failed.status = status
          reject(failed)
          return
        }
        const chunks = []
        let size = 0
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            request.destroy(new Error('response larger than ' + maxBytes + ' bytes'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => resolve({ buffer: Buffer.concat(chunks), url: target.href, status }))
        response.on('error', reject)
      })
      request.setTimeout(timeoutMs, () => request.destroy(new Error('timed out after ' + timeoutMs + ' ms')))
      request.on('error', reject)
      request.end()
    }
    if (!isHttps || !proxy) {
      start(undefined)
      return
    }
    // HTTPS through an HTTP proxy needs a CONNECT tunnel first.
    let proxyUrl
    try {
      proxyUrl = new URL(proxy)
    } catch (error) {
      reject(new Error('bad proxy URL: ' + proxy))
      return
    }
    const connect = http.request({
      host: proxyUrl.hostname,
      port: proxyUrl.port || 80,
      method: 'CONNECT',
      path: target.hostname + ':' + (target.port || 443),
      headers: { host: target.hostname + ':' + (target.port || 443) },
    })
    connect.setTimeout(timeoutMs, () => connect.destroy(new Error('proxy CONNECT timed out')))
    connect.on('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error('proxy CONNECT refused: HTTP ' + response.statusCode))
        return
      }
      start(socket)
    })
    connect.on('error', (error) => reject(new Error('proxy unreachable: ' + error.message)))
    connect.end()
  })
}

/** Follow redirects; each hop is one bounded attempt. */
export async function getBuffer(url, options = {}) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const result = await getOnce(current, options)
    if (result.redirect !== undefined) {
      current = result.redirect
      continue
    }
    return { buffer: result.buffer, url: result.url }
  }
  throw new Error('too many redirects from ' + url)
}

/**
 * Try a list of candidate URLs, each directly and (when a proxy exists) through
 * it, until one answers.
 *
 * Direct first is deliberate: a TUN-style VPN or a normally reachable GitHub
 * needs no proxy, and trying the proxy after a direct timeout still recovers a
 * user whose proxy is the only way out.
 *
 * @param {{url: string, via?: object}[]} candidates
 * @returns {Promise<{buffer: Buffer, url: string, via: object}>}
 */
export async function downloadAny(candidates, { proxy, timeoutMs = ATTEMPT_TIMEOUT_MS, headers, maxBytes } = {}) {
  const dial = proxy === undefined ? detectProxy() : proxy
  const errors = []
  // A status is only evidence about the thing it was asked of. The direct route asked
  // GitHub about this exact resource, so its 404 ("no such release") is ground truth;
  // a mirror is a third party that may not have synced, so its status is about the
  // mirror, not GitHub. Keep the direct answer when there is one, and remember which
  // route spoke so the caller can tell "GitHub said no" from "nobody we trust said
  // anything" - the two that must never be printed as the same sentence.
  let seenStatus = undefined
  let seenFromDirect = false
  const note = (status, fromDirect) => {
    if (typeof status !== 'number') return
    if (fromDirect || seenStatus === undefined) { seenStatus = status; seenFromDirect = fromDirect }
  }
  for (const candidate of candidates) {
    const candidateKind = (candidate.via && candidate.via.kind) || 'direct'
    const attempts = [{ proxy: undefined, via: candidate.via || { kind: 'direct' } }]
    if (dial !== undefined) attempts.push({ proxy: dial, via: { kind: 'proxy', proxy: dial } })
    for (const attempt of attempts) {
      try {
        const result = await getBuffer(candidate.url, { proxy: attempt.proxy, timeoutMs, headers, maxBytes })
        return { buffer: result.buffer, url: result.url, via: attempt.via }
      } catch (error) {
        note(error.status, candidateKind === 'direct')
        errors.push(attempt.via.kind + ': ' + error.message)
      }
    }
  }
  const failed = new Error('all download routes failed: ' + errors.join(' | '))
  if (seenStatus !== undefined) { failed.status = seenStatus; failed.fromDirect = seenFromDirect }
  throw failed
}

/** Asset URLs GitHub serves, with each mirror prefix tried after the direct one. */
export function assetCandidates(url, mirrors = []) {
  const list = [{ url, via: { kind: 'direct' } }]
  for (const mirror of mirrors) {
    if (typeof mirror !== 'string' || mirror === '') continue
    const base = mirror.endsWith('/') ? mirror : mirror + '/'
    list.push({ url: base + url, via: { kind: 'mirror', mirror: base } })
  }
  return list
}

/** Read one file out of a zip archive, by any of several possible names. */
export function extractZipEntry(buffer, wanted) {
  const names = Array.isArray(wanted) ? wanted : [wanted]
  const end = findEndOfCentralDirectory(buffer)
  if (end === undefined) throw new Error('not a zip archive')
  const count = buffer.readUInt16LE(end + 10)
  let offset = buffer.readUInt32LE(end + 16)
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('bad zip central directory')
    const method = buffer.readUInt16LE(offset + 10)
    const compressed = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    if (names.includes(name) || names.includes(name.split('/').pop())) {
      if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('bad zip local header')
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLength + localExtraLength
      const compressedBytes = buffer.subarray(start, start + compressed)
      if (method === 0) return compressedBytes
      if (method === 8) return inflateRawSync(compressedBytes)
      throw new Error('unsupported zip compression method ' + method)
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  throw new Error('no ' + names.join(' / ') + ' in the zip')
}

function findEndOfCentralDirectory(buffer) {
  const lowest = Math.max(0, buffer.length - 65557)
  for (let offset = buffer.length - 22; offset >= lowest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset
  }
  return undefined
}

/** Read every regular file out of a gzipped tar (npm pack's .tgz). */
export function extractTarGz(buffer) {
  const tar = gunzipSync(buffer)
  const entries = []
  let offset = 0
  let longName
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const rawName = cString(header, 0, 100)
    const size = parseInt(cString(header, 124, 12).trim() || '0', 8) || 0
    const type = String.fromCharCode(header[156] || 0)
    const prefix = cString(header, 345, 155)
    const dataStart = offset + 512
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === 'L') {
      longName = cString(data, 0, data.length)
      continue
    }
    if (type === 'x') {
      const path = paxPath(data)
      if (path !== undefined) longName = path
      continue
    }
    if (type === 'g') continue
    const name = longName || (prefix === '' ? rawName : prefix + '/' + rawName)
    longName = undefined
    if (type === '0' || type === '\0' || rawName === '') {
      if (name !== '') entries.push({ name, data: Buffer.from(data) })
    }
  }
  return entries
}

function cString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length)
  const end = slice.indexOf(0)
  return (end === -1 ? slice : slice.subarray(0, end)).toString('utf8')
}

function paxPath(data) {
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number(data.subarray(offset, space).toString('utf8'))
    if (!Number.isFinite(length) || length <= 0) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals !== -1 && record.slice(0, equals) === 'path') return record.slice(equals + 1)
    offset += length
  }
  return undefined
}
