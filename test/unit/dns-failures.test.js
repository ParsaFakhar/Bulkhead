'use strict'
// [dns-health] Two questions, answered as tests:
//
// 1. Does one container's failure block the others? The gate reads only the
//    requesting container's health, so a down/misrouted/unverified exit must
//    be invisible to every other context. (The shared Mullvad tunnel can
//    still take every exit down at once -- that is infrastructure, not the
//    gate, and each container then earns its own verdict.)
//
// 2. DNS failures at the exit are handled, not ignored. With proxyDNS a
//    SOCKS5 "host unreachable" reply surfaces as NS_ERROR_UNKNOWN_HOST;
//    it must be probe-worthy (ambiguous), and the verdict must explain it
//    in plain language on the blocked page and the badge.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const { decide, R } = require('../../src/decide.js')
const { explainDetail, rawDetail } = require('../../src/ui/fmt.js')

const UP_A = { ip: '10.124.0.20', port: 1080, host: 'se-got-wg-001', socksHost: 'se-got-wg-socks5-001', health: 'up' }
const UP_B = { ip: '10.124.0.30', port: 1080, host: 'de-fra-wg-002', socksHost: 'de-fra-wg-socks5-002', health: 'up' }

function st (healthA) {
  return {
    ready: true,
    strict: true,
    containers: {
      'firefox-container-1': { ...UP_A, health: healthA },
      'firefox-container-2': UP_B
    },
    probeTokens: new Set()
  }
}

const rq = (id, over = {}) => ({
  url: 'https://example.com/',
  cookieStoreId: id,
  type: 'main_frame',
  ...over
})

const TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
  'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket',
  'beacon', 'other'
]

test('a failing container does not block a healthy neighbour, for any request type', () => {
  for (const health of ['down', 'misrouted', 'unknown']) {
    const s = st(health)
    for (const type of TYPES) {
      const out = decide(s, rq('firefox-container-2', { type }))
      assert.equal(out.verdict, 'allow', `${health} neighbour blocked ${type}`)
      assert.equal(out.reason, R.OK)
    }
  }
})

test('a failing container blocks only itself, under its own reason', () => {
  const expected = { down: R.PROXY_DOWN, misrouted: R.MISROUTED, unknown: R.NOT_VERIFIED }
  for (const health of ['down', 'misrouted', 'unknown']) {
    const s = st(health)
    const out = decide(s, rq('firefox-container-1'))
    assert.equal(out.verdict, 'block', health)
    assert.equal(out.reason, expected[health])
  }
})

test('a failing container does not touch unmanaged, default or private contexts', () => {
  for (const health of ['down', 'misrouted', 'unknown']) {
    const s = st(health)
    // unmanaged container
    assert.equal(decide(s, rq('firefox-container-9')).verdict, 'allow')
    // default and private, unassigned here
    assert.equal(decide(s, rq('firefox-default')).verdict, 'allow')
    assert.equal(decide(s, rq('firefox-private')).verdict, 'allow')
  }
})

test('the default context going down does not block assigned containers', () => {
  const s = {
    ready: true,
    strict: true,
    containers: {
      'firefox-default': { ...UP_A, health: 'down' },
      'firefox-container-2': UP_B
    },
    probeTokens: new Set()
  }
  assert.equal(decide(s, rq('firefox-default')).verdict, 'block')
  assert.equal(decide(s, rq('firefox-container-2')).verdict, 'allow')
})

test('every container down at once is still each container\'s own verdict', () => {
  // The tunnel-drop case: all exits fail together. The gate must block each
  // for its own health, and a recovery of one must not wait for the others.
  const s = {
    ready: true,
    strict: true,
    containers: {
      'firefox-container-1': { ...UP_A, health: 'down' },
      'firefox-container-2': { ...UP_B, health: 'down' }
    },
    probeTokens: new Set()
  }
  assert.equal(decide(s, rq('firefox-container-1')).verdict, 'block')
  assert.equal(decide(s, rq('firefox-container-2')).verdict, 'block')
  s.containers['firefox-container-2'].health = 'up'
  assert.equal(decide(s, rq('firefox-container-2')).verdict, 'allow')
  assert.equal(decide(s, rq('firefox-container-1')).verdict, 'block')
})

// background.js wires browser.* at load and cannot be imported in node, so
// the error classification is pinned at the source level: the DNS constants
// must sit in AMBIGUOUS_ERRORS (probe-worthy), not in HARD_PROXY_ERRORS
// (instant conviction -- a dead tracker domain must not trip the killswitch).
test('DNS failures are classified as probe-worthy, not as hard proxy errors', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/background.js'), 'utf8')
  const setOf = (name) => {
    const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`))
    assert.ok(m, `${name} not found in background.js`)
    return m[1]
  }
  const ambiguous = setOf('AMBIGUOUS_ERRORS')
  const hard = setOf('HARD_PROXY_ERRORS')
  for (const err of ['NS_ERROR_UNKNOWN_HOST', 'NS_ERROR_DNS_LOOKUP_QUEUE_FULL']) {
    assert.ok(ambiguous.includes(`'${err}'`), `${err} missing from AMBIGUOUS_ERRORS`)
    assert.ok(!hard.includes(`'${err}'`), `${err} must not convict instantly`)
  }
})

test('the probe verdict can name the real Gecko error, not fetch\'s generic one', () => {
  // probe() upgrades the generic fetch TypeError to the constant
  // onErrorOccurred recorded for the same request; pin that wiring.
  const src = fs.readFileSync(path.join(__dirname, '../../src/background.js'), 'utf8')
  assert.ok(src.includes('probeError.set(token, d.error)'), 'probe errors are not recorded')
  assert.ok(/const gecko = probeError\.get\(token\)/.test(src), 'probe verdict does not read the recorded error')
  assert.ok(src.includes('probeError.delete(token)'), 'probe errors are not cleaned up')
})

test('a DNS failure at the exit is explained, not shown as a raw constant', () => {
  const relay = explainDetail('NS_ERROR_UNKNOWN_HOST')
  assert.ok(/DNS/i.test(relay), 'relay explanation does not mention DNS')
  assert.ok(/all containers at once/i.test(relay), 'relay explanation does not warn about the shared tunnel DNS')
  assert.notEqual(relay, 'NS_ERROR_UNKNOWN_HOST')
  // the constant is kept for bug reports
  assert.equal(rawDetail('NS_ERROR_UNKNOWN_HOST'), 'NS_ERROR_UNKNOWN_HOST')

  const custom = explainDetail('NS_ERROR_UNKNOWN_HOST', true)
  assert.ok(/DNS/i.test(custom))
  assert.ok(!/Mullvad/i.test(custom), 'custom exit must not be told to reconnect the Mullvad app')

  const queue = explainDetail('NS_ERROR_DNS_LOOKUP_QUEUE_FULL')
  assert.ok(/name lookups/i.test(queue))
  assert.equal(rawDetail('NS_ERROR_DNS_LOOKUP_QUEUE_FULL'), 'NS_ERROR_DNS_LOOKUP_QUEUE_FULL')
})
