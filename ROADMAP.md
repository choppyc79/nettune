# Roadmap

Ideas and known gaps not yet done. Most important first in each section.

## Decided

- **Automatic steering keeps leaving RPS off where hardware RSS has an RX queue per CPU**: the hardware already reaches every core there, and RPS would only add a hop to another CPU (as the kernel's scaling.rst says). Ports with fewer queues than CPUs keep RPS (the R6S's 4-queue r8125 on 8 cores), XPS is always set, and "On for every port" forces RPS everywhere.

## Features

- **"Is it working?" panel on Overview**: per-CPU NET_RX/NET_TX softirq rates, `softnet_stat` drops and time squeezes (to know when to raise `backlog` or `budget`), conntrack count against `nf_conntrack_max`.
- **"Settings changed, not applied" notice**: `/var/run/nettune.conf` already holds the settings of the last apply; compare it with the saved config (e.g. after a Restore, when Save & Apply does nothing).
- **Safer link-speed, EEE and pause changes**: warn when the port carries the LuCI session; a timed auto-revert like LuCI's rollback.
- **Threaded NAPI** (`/sys/class/net/<port>/threaded`, OpenWrt's `net.core.backlog_threaded`): off by default, only where the driver allows it, restored on Restore.
- **More conntrack settings**: hash size (`/sys/module/nf_conntrack/parameters/hashsize`), TCP time_wait and close_wait timeouts.
- **Ring buffers and interrupt coalescing** (`ethtool -G` / `-C`): "Do not change" by default, support read per port with `ethtool -g` / `-c`.
- **Flow offloading toggle** next to the SQM warning on Overview.

Not planned: TCP BBR and GSO/TSO toggles (help only traffic ending on the router, some risk).

## Known gaps

- **DSA switch ports** (mt7530, qca8k): only the conduit port is found, so EEE, pause and link speed can't reach `lan1`, `wan` and the other switch ports.
- **Platform NIC interrupts**: `nt_irqs` matches `/proc/interrupts` names ending in the port or device name; names like `edma_eth_tx0` (ipq40xx) or `<dev> rx` may not match, so pinning does nothing there, without a log line.
- **More than 32 CPUs**: CPU 32 and up are left out of the RPS/XPS masks.
- **XPS with more TX queues than chosen CPUs**: the extra queues get no CPU.
- **Pinning while irqbalance runs**: irqbalance is stopped after the pins, so the affinity kept for Restore can be irqbalance's rather than the kernel's.
- **Saved state**: `/etc/nettune.state` is taken once; a packet steering or irqbalance setting changed by hand afterwards is undone by Restore.
- **EEE off then on**: Restore turns EEE on but doesn't re-advertise it, so the link partner may not use it again.
- **Update check** compares with GitHub `main`, not the package feed, so "Update available" can show before apk/opkg has the new version.
- **Overview reads `nettune-status` text**: a change to its output can empty a pane; the rpcd `status` JSON has most of it. Its row labels are not translatable either.
- **Re-apply on every ifup** (wan, wan6, VPNs) redoes everything; only the ports and interrupts need it.
