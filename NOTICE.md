# Notices

Bulkhead TZ is GPL-3.0-only, like upstream Bulkhead.

## Upstream Bulkhead

Copyright S4N-T0S and Bulkhead contributors.
Source: https://github.com/S4N-T0S/Bulkhead

This fork integrates upstream networking/security fixes through commit
a85f41b (release 1.0.10), including null-terminated SOCKS failover, first-read
router gating, route-takeover checks, preconnect/websocket protection, Link
Preview handling, WebRTC policy controls and relay-list validation.

Modified upstream files include `background.js`, `decide.js`, `relays.js`,
`manifest.json`, `ui/fmt.js`, popup/options pages, tests and type declarations.
Modifications are marked in source where practical.

## DNS-health hardening

This release adds `health.js`: per-container probe scheduling, generation
guards, failure thresholds, cooldowns, jittered capped backoff and an aggregate
concurrency cap. DNS errors are probe-worthy, not instant container failures.
`proxy.onError` is diagnostic only.

## Timezone Lock

The page-realm timezone engine in `tz-realm.js` and the timezone tables in
`zones.js` are adapted from Timezone Lock v3.3.4 (MIT).

Timezone data: tzdb `zone.tab` (public domain).
Country names: umpirsky country-list (MIT).

## Trademarks

Mullvad is a trademark of Mullvad AB. This project is unofficial and not
affiliated with or endorsed by Mullvad AB.
