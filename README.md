<p align="center">
  <img src="icons/bulkhead.svg" width="96" alt="Bulkhead TZ icon">
</p>

<h1 align="center">Bulkhead TZ</h1>

<p align="center">
  <strong>Fail-closed per-container Mullvad exits for Firefox, with DNS-failure isolation and per-container timezone matching.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.2.0-0060df" alt="Version 1.2.0">
  <img src="https://img.shields.io/badge/Firefox-142%2B-FF7139?logo=firefoxbrowser&logoColor=white" alt="Firefox 142+">
  <img src="https://img.shields.io/badge/manifest-V2-0060df" alt="Manifest V2">
  <img src="https://img.shields.io/badge/license-GPL--3.0--only-blue" alt="GPL-3.0-only">
</p>

> [!IMPORTANT]
> **Unofficial.** Not affiliated with, endorsed by, or sponsored by Mullvad AB. Requires your own Mullvad account and the Mullvad app connected with WireGuard.

> [!WARNING]
> This extension is **unsigned**. Load it as a temporary add-on, or install it permanently in Firefox Nightly with `xpinstall.signatures.required = false`.

> [!IMPORTANT]
> make sure service workers are off on your Firefox

---

## Overview

Bulkhead TZ assigns a different Mullvad SOCKS5 exit to each Firefox container and **blocks that container rather than falling back to your real connection** when its exit is unverified or failed.

It is built for people who use Firefox containers with Mullvad and need:

- separate country exits per container,
- strict fail-closed routing,
- resilience against intermittent DNS failures,
- and timezone values that match the exit each container is actually using.

## Features

- **Per-container Mullvad SOCKS5 exits** with remote DNS (`proxyDNS: true`).
- **Fail-closed killswitch**: an assigned container blocks until its own exit is route-verified.
- **No browser/system proxy failover**: SOCKS routes terminate in `null`.
- **Per-container DNS-failure isolation**: health state, retry budgets, cooldowns, and backoff are scoped to one container.
- **Bounded probe concurrency**: prevents probe bursts without sharing health state between containers.
- **Stale-result protection**: an old probe result cannot verdict a reassigned container.
- **Route-takeover detection** for foreign proxy extensions, preconnects, and websockets.
- **Link Preview, WebRTC, and prefetch hardening**.
- **Per-container timezone matching** with pins, downstream-proxy measurement, and a live Verify probe.
- **Modern injection API**: uses `scripting.executeScript`.

## Requirements

| Component | Requirement |
| --- | --- |
| Firefox | **142+**, Manifest V2 |
| Mullvad | Active account; **Mullvad app connected with WireGuard** |
| Hostile networks | Enable the app’s **Anti-censorship** obfuscation: LWO, QUIC, or Shadowsocks |

## Installation

### Temporary add-on

1. Disable the original Bulkhead and any other proxy-owning extension.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…**.
4. Select the packaged `.xpi` / `.zip`, or select `manifest.json` if you are loading the extension source directly.

### Permanent install in Firefox Nightly

1. Open `about:config`.
2. Set `xpinstall.signatures.required` to `false`.
3. Install the packaged `.xpi`.

> [!CAUTION]
> Two extensions must not both own `proxy.onRequest`. Disable other proxy extensions before using Bulkhead TZ.

## Mullvad setup

1. Connect the Mullvad app using **WireGuard**.
2. In restrictive regions, open **Settings → VPN settings → Anti-censorship** and try LWO, QUIC, or Shadowsocks.
3. Confirm `https://mullvad.net/check` works in a normal tab before assigning containers.

Bulkhead TZ uses Mullvad SOCKS5 exits **inside** the Mullvad app’s WireGuard tunnel. It does not implement WireGuard itself.

## Firefox preferences

Set these in `about:config`:

| Preference | Value | Purpose |
| --- | --- | --- |
| `network.proxy.failover_direct` | `false` | Prevent direct fallback after proxy failure |
| `network.trr.mode` | `5` | Disable DNS-over-HTTPS that could bypass container DNS |

## Assigning containers

1. Open Bulkhead TZ settings.
2. Assign a Mullvad server to each container.
3. Leave **No container** unassigned unless you intentionally want it proxied.
4. Verify each container at `https://mullvad.net/check`.

An assigned container remains blocked until its own exit is verified. Unassigned normal/private contexts are not blocked by a managed container’s health.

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

health scheduler       Per-container generation, failure budget, jittered
                       capped backoff, aggregate concurrency cap.

alarms                 Safety tick, relay refresh, DoH/WebRTC checks.
```

The proxy router waits for settings to load before routing restored tabs. Every assigned route is checked against the proxy Firefox reports; anything else is blocked as rerouted.

## DNS-failure behavior

Bulkhead TZ treats intermittent DNS failures as container-scoped events:

- `NS_ERROR_UNKNOWN_HOST` and `NS_ERROR_DNS_LOOKUP_QUEUE_FULL` trigger a cooled-down probe instead of instantly convicting the container.
- A single failed probe does not immediately mark a healthy container down.
- Hard failures only convict when Firefox reports the container’s own verified proxy route.
- Retry backoff is jittered and capped per container.
- A shared concurrency cap limits probe bursts, but health verdicts remain isolated.
- `proxy.onError` is treated as a routing/listener fault, not as container DNS failure.

This prevents one container’s DNS problem from cascading into unrelated containers, while still failing closed when an assigned exit is genuinely unavailable.

## Obfuscation and hostile networks

**Does Bulkhead TZ use WireGuard or SOCKS5?**  
It uses Mullvad **SOCKS5** exits inside the Mullvad app’s **WireGuard** tunnel.

**Does the Mullvad app’s obfuscation apply?**  
Yes. When the app is connected with LWO, QUIC, or Shadowsocks, that obfuscation protects the outer tunnel carrying Bulkhead TZ’s SOCKS traffic. It does not obfuscate the inner SOCKS5 protocol itself.

**Can obfuscation be added to the extension?**  
Not as a VPN transport replacement with current WebExtension proxy APIs. The practical approach is to keep the Mullvad app connected with supported anti-censorship, then use Bulkhead TZ’s per-container SOCKS exits inside that tunnel.

## Security model

- **Fail-closed:** an assigned container with an unverified or failed exit blocks rather than falling back to direct.
- **Remote DNS:** `proxyDNS: true` keeps DNS inside the SOCKS exit.
- **Connection isolation:** `connectionIsolationKey` is set per container.
- **No silent failover:** the proxy list terminates in `null`.
- **Route verification:** probes must travel the container’s own proxy and, for Mullvad relays, answer from the expected exit hostname.
- **Takeover detection:** requests rerouted by another proxy extension are blocked.

## Timezone matching

Bulkhead TZ can make pages in each container present the IANA timezone of the exit they are proven to use.

Supported modes include:

- match the verified exit IP,
- match the assigned Bulkhead server,
- pin a specific IANA zone,
- or turn matching off.

It also supports downstream-proxy page-path measurement for chained exits, MAIN-world `document_start` injection, and a live **Verify** probe that checks what the page realm actually presents.

## Limitations

- A shared Mullvad tunnel remains a shared failure domain; per-container isolation cannot prevent a real tunnel-wide outage.
- The extension does not implement WireGuard, LWO, QUIC, or Shadowsocks itself.
- Timezone matching cannot patch service workers; cross-origin workers may remain unpatched.
- The extension is unsigned unless you sign it yourself.
- ISP interference and local network conditions can still affect connectivity.

## Attribution and license

- Upstream **Bulkhead** © S4N-T0S — <https://github.com/S4N-T0S/Bulkhead> (GPL-3.0).
- **Timezone Lock** userscript v3.3.4 (MIT) — realm engine and timezone tables adapted.
- Timezone data: tzdb `zone.tab` (public domain).
- Country names: umpirsky country-list (MIT).

This project is **GPL-3.0-only**. See [`LICENSE`](LICENSE) and [`NOTICE.md`](NOTICE.md).

Mullvad is a trademark of Mullvad AB. This project is unofficial and not affiliated with or endorsed by Mullvad AB.
