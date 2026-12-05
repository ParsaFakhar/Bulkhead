'use strict'
// Per-container health scheduling. No browser APIs: the background supplies
// the probe runner and verdict sink. A shared concurrency cap protects the
// one Mullvad tunnel from probe bursts; it is NOT shared health state.
;(function (root) {
  const DEFAULTS = {
    maxConcurrent: 3,
    failureThreshold: 2,
    retryBaseMs: 2000,
    retryMaxMs: 60000,
    healthyMs: 10 * 60 * 1000,
    errorCooldownMs: 15000
  }

  /**
   * @typedef {{ health: Health | null, detail: string, exitIp?: string }} HealthResult
   * @typedef {{ kind: 'up'|'retry'|'down'|'misrouted'|'taken'|'inconclusive', detail: string, exitIp?: string }} ProbeOutcome
   */

  /** @param {{ run: (id: string, key: string, attempt: number) => Promise<ProbeOutcome>, onResult: (id: string, result: HealthResult) => void, now?: () => number, random?: () => number, setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, maxConcurrent?: number, failureThreshold?: number, retryBaseMs?: number, retryMaxMs?: number, healthyMs?: number, errorCooldownMs?: number }} opts */
  function createScheduler (opts) {
    const cfg = { ...DEFAULTS, ...opts }
    const now = opts.now || Date.now
    const random = opts.random || Math.random
    const setTimer = opts.setTimeout || setTimeout
    const clearTimer = opts.clearTimeout || clearTimeout
    /** @type {Map<string, { key: string, generation: number, failures: number, nextAt: number, lastErrorAt: number, inFlight: boolean, queued: boolean, timer: ReturnType<typeof setTimeout> | null }>} */
    const records = new Map()
    let active = 0

    /** @param {number} ms */
    const jitter = ms => Math.round(ms * (0.8 + random() * 0.4))
    /** @param {number} failures */
    const retryDelay = failures => jitter(Math.min(cfg.retryMaxMs, cfg.retryBaseMs * 2 ** Math.max(0, Math.min(failures, 8) - 1)))

    /** @param {string} id */
    function arm (id) {
      const r = records.get(id)
      if (!r || r.timer !== null || r.inFlight) return
      const delay = Math.max(0, r.nextAt - now())
      r.timer = setTimer(() => {
        const cur = records.get(id)
        if (!cur) return
        cur.timer = null
        request(id, true)
      }, delay)
    }

    /** @param {string} id @param {boolean} [force] */
    function request (id, force = false) {
      const r = records.get(id)
      if (!r || r.inFlight || r.queued) return
      if (!force && now() < r.nextAt) return
      if (force) r.nextAt = now()
      if (r.timer !== null) {
        clearTimer(r.timer)
        r.timer = null
      }
      r.queued = true
      pump()
    }

    function pump () {
      for (const [id, r] of records) {
        if (active >= cfg.maxConcurrent) return
        if (!r.queued || r.inFlight || now() < r.nextAt) continue
        r.queued = false
        r.inFlight = true
        active++
        const generation = r.generation
        const attempt = r.failures + 1
        Promise.resolve()
          .then(() => opts.run(id, r.key, attempt))
          .then(outcome => settle(id, generation, outcome))
          .catch(e => settle(id, generation, { kind: 'retry', detail: e instanceof Error ? e.message : String(e) }))
          .finally(() => {
            const cur = records.get(id)
            if (cur && cur.generation === generation) {
              cur.inFlight = false
              active--
              arm(id)
              pump()
            } else {
              active--
              pump()
            }
          })
      }
    }

    /** @param {string} id @param {number} generation @param {ProbeOutcome} outcome */
    function settle (id, generation, outcome) {
      const r = records.get(id)
      if (!r || r.generation !== generation) return
      if (outcome.kind === 'up') {
        r.failures = 0
        r.nextAt = now() + jitter(cfg.healthyMs)
        opts.onResult(id, { health: 'up', detail: outcome.detail, exitIp: outcome.exitIp })
        return
      }
      if (outcome.kind === 'misrouted' || outcome.kind === 'taken') {
        r.failures = cfg.failureThreshold
        r.nextAt = now() + retryDelay(r.failures)
        opts.onResult(id, { health: outcome.kind, detail: outcome.detail })
        return
      }
      r.failures++
      r.nextAt = now() + retryDelay(r.failures)
      if (outcome.kind === 'down' || (outcome.kind === 'retry' && r.failures >= cfg.failureThreshold)) {
        opts.onResult(id, { health: 'down', detail: outcome.detail })
      }
      // 'inconclusive' and the first 'retry' deliberately do not change a
      // healthy container's verdict. Unknown containers remain blocking.
    }

    return {
      /** @param {string} id @param {string} key */
      sync (id, key) {
        const old = records.get(id)
        if (old && old.key === key) return
        if (old && old.timer !== null) clearTimer(old.timer)
        records.set(id, {
          key,
          generation: (old ? old.generation : 0) + 1,
          failures: 0,
          nextAt: now(),
          lastErrorAt: -Infinity,
          inFlight: false,
          queued: false,
          timer: null
        })
        request(id, true)
      },
      /** @param {string} id */
      remove (id) {
        const r = records.get(id)
        if (!r) return
        if (r.timer !== null) clearTimer(r.timer)
        records.delete(id)
      },
      request,
      /** @param {string} id @param {string} key */
      error (id, key) {
        const r = records.get(id)
        if (!r || r.key !== key) return false
        const t = now()
        if (t - r.lastErrorAt < cfg.errorCooldownMs) return false
        r.lastErrorAt = t
        request(id, true)
        return true
      },
      /** A hard failure of this container's own verified proxy route. @param {string} id @param {string} key */
      hard (id, key) {
        const r = records.get(id)
        if (!r || r.key !== key) return
        r.failures = cfg.failureThreshold
        r.nextAt = now() + retryDelay(r.failures)
        if (r.timer !== null) {
          clearTimer(r.timer)
          r.timer = null
        }
        arm(id)
      },
      /** @param {Iterable<string>} ids */
      retain (ids) {
        const keep = new Set(ids)
        for (const id of records.keys()) if (!keep.has(id)) this.remove(id)
      },
      tick () {
        for (const id of records.keys()) request(id)
      },
      /** @param {string} id */
      snapshot (id) {
        const r = records.get(id)
        return r ? { key: r.key, failures: r.failures, nextAt: r.nextAt, inFlight: r.inFlight, queued: r.queued, active } : null
      },
      activeCount () { return active }
    }
  }

  const api = { createScheduler }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.healthlib = api
})(globalThis)
