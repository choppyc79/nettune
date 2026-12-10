# nettune

Network tuning for OpenWrt routers, with LuCI pages under **Network → nettune**: CPU governor, packet steering (RPS/XPS/RFS), NIC interrupts, port features, connection tracking timeouts and kernel queue limits.

It started as `r6s-tune` for the NanoPi R6S. From 2.0.0 nothing in it is specific to that board: ports, CPU count and available governors are detected, and what gets set is chosen in `/etc/config/nettune`.

## What it sets

Everything is chosen on the Tuning tab and stored in `/etc/config/nettune`. The defaults only use the first three tabs.

**Packet steering**

| Setting | Default | Meaning |
|---|---|---|
| Receive steering (RPS/XPS) | Automatic | Software steering on every physical Ethernet port, except ports whose hardware RSS already has an RX queue per CPU. Can be forced on for every port, or off. |
| Receive CPUs (RPS) | all CPUs | All CPUs, the fast cores only, or a list you tick. On an R6S, "fast cores only" is the `f0` mask. |
| Transmit CPUs (XPS) | all CPUs | Same choices. The CPUs are spread over the port's TX queues, so it only matters on ports with more than one. |
| RFS flows per queue | 128 | Receive Flow Steering table size; 0 turns it off. |
| OpenWrt packet steering | turned off | The built-in packet steering rewrites the masks on network events. |

**Interrupts**

| Setting | Default | Meaning |
|---|---|---|
| NIC interrupts | Automatic | Automatic runs irqbalance only when a port uses hardware RSS. The alternatives are pinning to chosen CPUs, always irqbalance, neither, or leaving it alone. |
| Interrupt CPUs | fast cores | Used when pinning: each port interrupt goes to the next CPU in the list. |

**CPU**

| Setting | Default | Meaning |
|---|---|---|
| CPU governor | `performance` | Any governor the device offers, or leave it alone. |

**Port features** (need the `ethtool` package, which the Software tab can install; all default to "do not change")

| Setting | Meaning |
|---|---|
| Ports | The ports the three settings below apply to; none selected means all. |
| Energy Efficient Ethernet | On or off. Changing it re-negotiates the link. |
| Flow control (pause frames) | On or off. Changing it re-negotiates the link. |
| Receive offload (GRO) | On or off. |

**Connections** (all empty by default, which leaves the value alone)

| Setting | Meaning |
|---|---|
| UDP timeout | `net.netfilter.nf_conntrack_udp_timeout`: seconds a UDP flow seen in one direction only is remembered. |
| UDP stream timeout | `net.netfilter.nf_conntrack_udp_timeout_stream`: seconds an idle two-way UDP flow (game, call, VPN) is remembered. |
| TCP established timeout | `net.netfilter.nf_conntrack_tcp_timeout_established` |
| Connection table size | `net.netfilter.nf_conntrack_max` |

**Expert** (all empty by default)

| Setting | Meaning |
|---|---|
| Backlog queue length | `net.core.netdev_max_backlog` |
| Packets per poll round | `net.core.netdev_budget` |
| Poll round time limit | `net.core.netdev_budget_usecs` |

Each field shows the value in effect as its placeholder. Emptying one puts back the value from before nettune at the next Apply.

A port counts as hardware RSS when it has more than one RX queue and at least one MSI interrupt vector per RX queue. That is detected per port, so there is no driver list to keep.

Automatic steering leaves RPS off on such a port only when it has at least one RX queue per CPU, where the hardware already reaches every core. With fewer queues than CPUs, for example a 4-queue `r8125` port on the 8-core R6S, the port gets RPS and RFS as well, so the chosen receive CPUs still apply. XPS is set on every port unless steering is off.

Fast cores are the CPUs within 10% of the best `cpu_capacity` (or top frequency where the kernel reports no capacity). On a router whose cores are all the same, that is every CPU.

Physical Ethernet ports are the network devices that have a driver and no device type, which leaves out wireless, DSA switch ports, bridges and VLANs.

The first Apply saves what it finds. Restore puts back only what Apply changed: governor, packet steering, irqbalance, pinned interrupts, kernel limits and port features, and it resets the queues.

## Pages

**Overview** shows at a glance whether the tuning is applied and starts at boot, the governor, OpenWrt packet steering, irqbalance and firewall flow offloading. Below that, a ports table (driver, link, queues, steering mode, RPS, XPS and interrupt CPUs) and a CPU table (type, top speed, governor, and which CPUs do receive steering and NIC interrupts).

| Control | Runs |
|---|---|
| Apply / Re-apply | `/etc/init.d/nettune start` |
| Restore | `/etc/init.d/nettune stop` |
| Enable / Disable at boot | `/etc/init.d/nettune enable` / `disable` |
| Refresh | re-reads the status |

Restore only lasts past a reboot if start at boot is disabled as well.

**Tuning** edits `/etc/config/nettune`. Save & Apply re-applies straight away while the tuning is applied; otherwise the settings are used at the next Apply or boot.

At boot, with start at boot enabled, the tuning is applied as soon as the first network interface comes up (`/etc/hotplug.d/iface/99-nettune`) rather than when the rc.d queue reaches `S99nettune`, which on some builds is a minute or more later. Restore turns that off until the next boot.

While the tuning is applied it is also re-applied whenever a network device appears (`/etc/hotplug.d/net/99-nettune`). That covers ports plugged in later, and platform hotplug scripts that reset the settings on those events: the rockchip target's `40-net-smp-affinity` re-sets the interrupt CPUs of the ports every time, for example when `pppoe-wan` or an `ifb` device is created after boot.

**Software** lists the packages nettune uses and installs a missing one with the router's own package manager, `apk` on OpenWrt 25.12 and later or `opkg` before that. `irqbalance` and `luci-app-irqbalance` are installed with nettune, so the tab is for `ethtool` or for one that failed to install then:

| Package | Used for |
|---|---|
| `irqbalance` | The Automatic and irqbalance choices for NIC interrupts. |
| `ethtool` | The Port features tab. |
| `luci-app-irqbalance` | A LuCI page for irqbalance's own settings. |

Install refreshes the package lists first, so the router needs internet access. If the tuning is applied it is re-applied afterwards, so the new package is used straight away.

**Advanced** has the updater and the output of `/usr/sbin/nettune-status`, which also works over SSH.

Syslog (`logread -e nettune`) gets one line per port and one summary line on `start`, one `re-applied` line on Save & Apply, a hotplug re-apply or a boot that finds it already applied, one line on `stop`, and one line when nettune is installed, updated or removed.

## Updating

On the Advanced tab, **Check for updates** compares the installed version with the one on `main`. If `main` is newer, an **Update to x.y.z** button appears.

Update downloads `install.sh` from `main`, syntax-checks it and runs it, then reloads the page. It replaces the scripts and LuCI files, and installs `irqbalance` and `luci-app-irqbalance` if they are missing. Your settings and the tuning in effect are not touched: press Re-apply afterwards to run the new script.

Nothing contacts GitHub until you press one of those buttons, and nothing contacts the package feeds until you press Install on the Software tab.

## Install on a running router

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh
```

Then reload the LuCI page (Ctrl+F5 if the menu entry does not show).

The script copies the files into place, adds them to `/etc/sysupgrade.conf` so they survive a sysupgrade, clears the LuCI cache and reloads rpcd. An existing `/etc/config/nettune` is never overwritten.

It also installs `irqbalance` and `luci-app-irqbalance` if they are missing, refreshing the package lists first, so the router needs internet access. If that fails nettune is still installed: the failure is printed and logged, and the Software tab can install them later. Remove leaves both packages installed.

It does not start or enable `nettune`: use Apply and the boot button on the Overview tab.

**Coming from r6s-tune:** the same command takes over. It keeps the saved pre-tune state and the boot setting, re-applies if the tuning was live, and removes the `r6s-tune` files.

To remove (runs `stop` and `disable` first, so the pre-tune settings are put back):

```sh
wget -qO- https://raw.githubusercontent.com/choppyc79/nettune/main/install.sh | sh -s remove
```

## Build into firmware

Buildroot, as a feed (needs the `luci` feed, the Makefile includes `feeds/luci/luci.mk`):

```sh
echo 'src-git nettune https://github.com/choppyc79/nettune.git' >>feeds.conf.default
./scripts/feeds update nettune
./scripts/feeds install luci-app-nettune
```

Then select **LuCI → Applications → luci-app-nettune** in `make menuconfig`. It depends on `irqbalance` (packages feed) and `luci-app-irqbalance` (luci feed), which are selected with it.

Installed as a package, the init script is enabled by the standard package postinst, so it runs at boot unless you disable it. `/etc/config/nettune` is a conffile. The Update button still works there: it writes the newer files over the packaged ones.

Image Builder: add `irqbalance luci-app-irqbalance` to `PACKAGES`, copy `luci-app-nettune/htdocs/*` to `files/www/` and `luci-app-nettune/root/*` to `files/`. Add an `/etc/rc.d/S99nettune` symlink to `../init.d/nettune` if it should run at first boot.

## Layout

```
install.sh                                  installer for a running router, also run by Update
luci-app-nettune/
  Makefile                                  luci.mk package, version read from the version file
  htdocs/luci-static/resources/view/nettune/
    overview.js                             Overview tab
    tuning.js                               Tuning tab
    software.js                             Software tab
    advanced.js                             Advanced tab
  root/etc/config/nettune                   settings
  root/etc/init.d/nettune                   init script (procd, reloads on config change)
  root/etc/hotplug.d/iface/99-nettune       applies at the first ifup after boot
  root/etc/hotplug.d/net/99-nettune         re-applies when a network device appears
  root/usr/sbin/nettune-status              text status
  root/usr/libexec/nettune-call             JSON backend: status, check, update, packages, install
  root/usr/share/nettune/lib.sh             shared shell functions: ports, CPUs, interrupts, sysctls
  root/usr/share/nettune/version            version, compared by the updater
  root/lib/upgrade/keep.d/nettune           keeps the saved state across sysupgrade
  root/usr/share/luci/menu.d/luci-app-nettune.json
  root/usr/share/rpcd/acl.d/luci-app-nettune.json
```

## Releasing

Work is done on `dev` and merged to `main` by pull request.

Routers only see an update when `luci-app-nettune/root/usr/share/nettune/version` on `main` goes up, so bump it in any pull request that changes `luci-app-nettune/` or `install.sh`. The `lint` check fails the pull request if you forget.

## Licence

GPL-2.0-only, the same licence as OpenWrt. See `LICENSE`.
