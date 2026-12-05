# Bulkhead TZ

> **Fail-closed per-container Mullvad exits for Firefox — hardened against cross-container DNS failures, with per-container timezone matching.**

![Version](https://img.shields.io/badge/version-1.2.0-0060df)
![Firefox](https://img.shields.io/badge/Firefox-142%2B-FF7139?logo=firefoxbrowser&logoColor=white)
![Manifest](https://img.shields.io/badge/manifest-V2-0060df)
![License](https://img.shields.io/badge/license-GPL--3.0--only-blue)
![Node](https://img.shields.io/badge/node-24%2B-339933?logo=node.js&logoColor=white)
![Tests](https://img.shields.io/badge/tests-191_passing-success)
![AMO lint](https://img.shields.io/badge/addons--linter-0%2F0%2F0-success)

Bulkhead TZ assigns a different Mullvad SOCKS5 exit to each Firefox container and **blocks that container rather than falling back to your real connection** when its exit is unverified or failed. This release integrates upstream Bulkhead networking fixes and replaces the fork’s ad-hoc DNS health probing with an isolated, bounded, per-container scheduler.

> [!IMPORTANT]
> **Unofficial.** Not affiliated with, endorsed by, or sponsored by Mullvad AB. Requires your own Mullvad account and the Mullvad app connected with WireGuard.

> [!WARNING]
> The published `.xpi` is **unsigned**. Load it as a temporary add-on, or install permanently in Firefox Nightly with `xpinstall.signatures.required = false`.

---

## Table of contents

- [Why this fork](#why-this-fork)
- [Features](#features)
- [Screenshots](#screenshots)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [DNS-failure hardening](#dns-failure-hardening)
- [Obfuscation and hostile networks](#obfuscation-and-hostile-networks)
- [Security model](#security-model)
- [Timezone matching](#timezone-matching)
- [Limitations](#limitations)
- [Development](#development)
- [Verification status](#verification-status)
- [Attribution and license](#attribution-and-license)

---

## Why this fork

The upstream project already provides a fail-closed per-container killswitch. This fork adds:

1. **DNS-failure hardening** — intermittent `dnsNotFound` / `NS_ERROR_UNKNOWN_HOST` failures are investigated, isolated per container, and retried with bounded backoff instead of cascading.
2. **Upstream integration** — networking/security fixes from [`S4N-T0S/Bulkhead`](https://github.com/S4N-T0S/Bulkhead) through `a85f41b` (1.0.10).
3. **Timezone matching** — pages in each container present the IANA timezone of the exit they are proven to use, defeating derived-timezone fingerprinting.

## Features

- **Per-container Mullvad SOCKS5 exits** with remote DNS (`proxyDNS: true`).
- **Fail-closed killswitch**: an assigned container blocks until its own exit is route-verified.
- **No browser/system proxy failover**: SOCKS routes terminate in `null`.
- **Per-container health isolation**: failure budgets, cooldowns, and backoff are scoped to one container.
- **Bounded probe concurrency**: a shared resource cap prevents probe bursts without sharing health state.
- **Stale-result protection**: a probe result cannot verdict a reassigned container.
- **Route-takeover detection** for foreign proxy extensions, preconnects, and websockets.
- **Link Preview, WebRTC, and prefetch hardening** from upstream.
- **Per-container timezone matching** with pins, downstream-proxy measurement, and a live Verify probe.
- **Modern injection API**: `scripting.executeScript` instead of legacy `tabs.executeScript`.

## Screenshots

| Containers | Popup | Blocked page |
| --- | --- | --- |
| ![Containers](assets/containers-dark.png) | ![Popup](assets/popup-dark.png) | ![Blocked page](assets/blocked-page-dark.png) |

## Requirements

| Component | Requirement |
| --- | --- |
| Firefox | **142+** (targeted at Nightly 163), Manifest V2 |
| Mullvad | Active account; **Mullvad app connected with WireGuard** |
| Hostile networks | Enable the app’s **Anti-censorship** obfuscation (LWO / QUIC / Shadowsocks) |
| Development | Node **24+**, npm |

## Quick start

### 1. Prepare Mullvad

1. Connect the Mullvad app using **WireGuard**.
2. In restrictive regions, enable **Settings → VPN settings → Anti-censorship** and try LWO, QUIC, or Shadowsocks.
3. Confirm `https://mullvad.net/check` works in a normal tab before assigning containers.

### 2. Set Firefox preferences

In `about:config`:

| Preference | Value | Purpose |
| --- | --- | --- |
| `network.proxy.failover_direct` | `false` | Prevent direct fallback after proxy failure |
| `network.trr.mode` | `5` | Disable DNS-over-HTTPS that could bypass container DNS |

### 3. Install the extension

Download the latest build from this repository:

- [`bulkhead-tz-1.2.0.xpi`](bulkhead-tz-1.2.0.xpi)
- [`bulkhead-tz-1.2.0-fixed.zip`](bulkhead-tz-1.2.0-fixed.zip)

Then either:

- **Temporary:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → select the `.xpi` or `src/manifest.json`.
- **Permanent (Nightly):** set `xpinstall.signatures.required = false`, then install the `.xpi`.

> [!CAUTION]
> Disable the original Bulkhead and any other proxy-owning extension. Two extensions must not both own `proxy.onRequest`.

### 4. Assign containers

Open Bulkhead TZ settings and assign a Mullvad server to each container. Leave **No container** unassigned unless you intentionally want it proxied. Verify each container at `https://mullvad.net/check`.

## How it works

```text
proxy.onRequest        container -> [SOCKS5 ProxyInfo, null]
                       proxyDNS: true
                       connectionIsolationKey: cookieStoreId

webRequest.onBefore    decide(state, request + route) -> allow | block
                       The blocking gate is the sole authority.

webRequest.onError     Hard errors on the container's own verified route
                       mark that container down. Ambiguous errors schedule
                       a cooled-down, route-verified probe.

health.js              Per-container generation, failure budget, jittered
                       capped backoff, aggregate concurrency cap.

alarms                 Safety tick, relay refresh, DoH/WebRTC checks.
```

The proxy router waits for the first settings read before routing restored tabs. Every assigned route is checked against the proxy Firefox reports; anything else is blocked as rerouted.

## DNS-failure hardening

This release addresses intermittent `dnsNotFound` / `NS_ERROR_UNKNOWN_HOST` failures:

- **Confirmed fixes**
  - SOCKS routes now end in `null`, preventing browser-defined failover.
  - The router waits for settings hydration before routing restored tabs.
  - DNS errors are treated as ambiguous: they trigger a cooled-down probe, not an instant container conviction.
  - Health state, retry budgets, and backoff are per container.
  - Stale probe results cannot verdict a reassigned container.
  - `proxy.onError` is logged as a routing/listener fault, not blamed on container DNS.

- **Root-cause summary**
  - The branch had routing/probe defects independent of the ISP.
  - There was no single global unhealthy flag in the gate; cross-container simultaneity can still arise from the shared Mullvad tunnel, policy blocks, or multiplied probe load.
  - The fix isolates verdicts and bounds load. It cannot make independent SOCKS exits survive a genuinely shared tunnel outage.

See [`HANDOFF/FINAL.md`](HANDOFF/FINAL.md) and [`HANDOFF/UPSTREAM.md`](HANDOFF/UPSTREAM.md) for the full investigation.

## Obfuscation and hostile networks

**Does Bulkhead use WireGuard or SOCKS5?**  
Bulkhead uses Mullvad **SOCKS5** exits inside the Mullvad app’s **WireGuard** tunnel. It does not import WireGuard configs or implement WireGuard itself.

**Does the app’s obfuscation apply?**  
Yes. When the Mullvad app is connected with LWO/QUIC/Shadowsocks, that obfuscation protects the outer tunnel carrying Bulkhead’s SOCKS traffic. It does not obfuscate the inner SOCKS5 protocol itself.

**Can obfuscation be added to the extension?**  
Not as a VPN transport replacement with current WebExtension proxy APIs. Practical workaround: keep the Mullvad app connected with supported anti-censorship, then use Bulkhead’s per-container SOCKS exits inside that tunnel.

## Security model

- **Fail-closed:** an assigned container with an unverified or failed exit blocks rather than falling back to direct.
- **Remote DNS:** `proxyDNS: true` keeps DNS inside the SOCKS exit. `dns.resolve` is used only as a DoH warning helper, not as a container DNS path.
- **Connection isolation:** `connectionIsolationKey` is set per container.
- **No silent failover:** the proxy list terminates in `null`.
- **Route verification:** probes must travel the container’s own proxy and, for Mullvad relays, answer from the expected exit hostname.
- **Minimal permissions:** proxy, webRequest, storage, contextual identities, cookies, DNS, alarms, notifications, privacy, clipboard, scripting, and host access required for routing.

## Timezone matching

The fork retains per-container timezone matching:

- Match the verified exit IP, the assigned Bulkhead server, a pinned IANA zone, or off.
- Downstream-proxy page-path measurement for chained exits.
- MAIN-world `document_start` injection.
- A live **Verify** probe that replays CreepJS-style derivations in the page realm.

Configure per-context behavior in the settings page or popup.

## Limitations

- A shared Mullvad tunnel remains a shared failure domain; per-container isolation cannot prevent a real tunnel-wide outage.
- Live Nightly 163/macOS/Mullvad/ISP reproduction was **not** possible in the investigation sandbox. See [`HANDOFF/TEST_PLAN.md`](HANDOFF/TEST_PLAN.md).
- Timezone matching cannot patch service workers; cross-origin workers may remain unpatched.
- The extension is unofficial and unsigned unless you sign it yourself.

## Development

```sh
npm ci
npm test
npm run lint
npm run typecheck
npm run lint:amo
npm run build
```

Build output: `dist/bulkhead_tz-1.2.0.zip`.

### Project layout

```text
src/
  manifest.json
  background.js       Runtime wiring, router, gate, probe flow
  decide.js           Pure allow/block decision function
  health.js           Per-container health scheduler
  relays.js           Mullvad relay parsing/cache helpers
  tz.js               Timezone delivery/modes/Verify
  tz-realm.js         Page-realm timezone engine (vendored/adapted)
  zones.js            Offline geography tables
  ui/                 Shared UI helpers
  popup/ options/     Extension UI
test/
  unit/               Node test suite
  e2e/                Real-Firefox self-tests
HANDOFF/              Investigation, sources, answers, test plan, final report
```

## Verification status

Automated checks in the investigation sandbox:

- **191 unit tests passing**
- ESLint passing
- TypeScript check passing
- addons-linter: **0 errors, 0 warnings, 0 notices**
- `web-ext build` successful

Live browser/tunnel validation remains user-side; exact steps are in [`HANDOFF/TEST_PLAN.md`](HANDOFF/TEST_PLAN.md).

## Attribution and license

- Upstream **Bulkhead** © S4N-T0S — <https://github.com/S4N-T0S/Bulkhead> (GPL-3.0).
- **Timezone Lock** userscript v3.3.4 (MIT) — realm engine and timezone tables adapted.
- Timezone data: tzdb `zone.tab` (public domain). Country names: umpirsky country-list (MIT).

This project is **GPL-3.0-only**. See [`LICENSE`](LICENSE) and [`src/NOTICE.md`](src/NOTICE.md).

Mullvad is a trademark of Mullvad AB. This project is unofficial and not affiliated with or endorsed by Mullvad AB.
