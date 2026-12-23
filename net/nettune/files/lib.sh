#!/bin/sh
# sourced by /etc/init.d/nettune, the luci.nettune rpcd plugin and nettune-status

NT_CPU=/sys/devices/system/cpu
# kernel limits and conntrack timeouts: uci option=sysctl key
NT_SYSCTL="backlog=net.core.netdev_max_backlog
budget=net.core.netdev_budget
budget_usecs=net.core.netdev_budget_usecs
ct_max=net.netfilter.nf_conntrack_max
ct_udp=net.netfilter.nf_conntrack_udp_timeout
ct_udp_stream=net.netfilter.nf_conntrack_udp_timeout_stream
ct_tcp=net.netfilter.nf_conntrack_tcp_timeout_established"

# sysctl key -> its file
nt_sysctl() { echo "/proc/sys/$(echo "$1" | tr . /)"; }

# the settings Apply uses, without those only LuCI reads (a change there needs no re-apply)
nt_conf() { uci -q show nettune | grep -v '\.update_check='; }

# a traffic shaper runs on any interface, whatever set it up (SQM, qosify, a tc script): a qdisc
# that is neither one the kernel uses by itself nor an ingress hook, or one with a bandwidth set
nt_shaper() {
	tc qdisc show 2>/dev/null | awk -v d="$(cat /proc/sys/net/core/default_qdisc 2>/dev/null)" '
		/ bandwidth [0-9]/ || ($2 != d && $2 !~ /^(noop|noqueue|mq|fq_codel|pfifo_fast|ingress|clsact)$/) { f = 1 }
		END { exit !f }'
}

# speeds in Mb/s port $1 supports, slowest first, from its link modes (needs ethtool)
nt_speeds() {
	ethtool "$1" 2>/dev/null | sed -n '/Supported link modes:/,/:/{s/^.*modes://; p}' |
		grep -o '[0-9]*base' | sed 's/base//' | sort -nu | xargs
}

# $1=port $2=eee|pause|gro -> on|off (pause: "rx tx autoneg", each on|off; needs ethtool)
nt_nic() {
	local v
	case "$2" in
		# without a link, negotiated pause reads off (r8169) whatever it will be: count it as on
		pause) ethtool -a "$1" 2>/dev/null |
			awk -v up="$(cat "/sys/class/net/$1/carrier" 2>/dev/null)" '/^Auto/ { a = $2 } /^RX:/ { r = $2 } /^TX:/ { t = $2 }
				END { if (up != 1 && a != "off") r = t = "on"
					print (r == "on" ? "on" : "off"), (t == "on" ? "on" : "off"), (a == "off" ? "off" : "on") }'
			return ;;
		# unknown while the port can't answer yet (r8169 before it opens), so it is still set;
		# otherwise the status alone, as some drivers keep listing advertised modes when off.
		# By its value, as ethtool 6.15 (OpenWrt 25.12) prints it without the "EEE status:" label
		eee)   v=$(ethtool --show-eee "$1" 2>/dev/null) || { echo unknown; return; }
			echo "$v" | grep -q 'enabled - ' ;;
		gro)   ethtool -k "$1" 2>/dev/null | grep -q '^generic-receive-offload: on' ;;
	esac && echo on || echo off
}

# physical Ethernet ports: have a driver and no DEVTYPE (wlan, dsa, bridge, vlan all set one)
nt_ports() {
	local d
	for d in /sys/class/net/*; do
		[ -e "$d/device/driver" ] || continue
		grep -qs '^DEVTYPE=' "$d/uevent" || echo "${d##*/}"
	done
}

# port $1 spreads its load in hardware (RSS): more than one RX queue, each with its own MSI vector
nt_rss() {
	local d=/sys/class/net/$1
	set -- "$d"/queues/rx-*
	[ $# -gt 1 ] && [ "$(ls "$d/device/msi_irqs" 2>/dev/null | wc -l)" -ge $# ]
}

# CPU numbers
nt_cpus() {
	local c
	for c in "$NT_CPU"/cpu[0-9]*; do echo "${c##*cpu}"; done | sort -n
}

# relative speed of CPU $1: its capacity, else its top frequency, else all equal
nt_speed() {
	cat "$NT_CPU/cpu$1/cpu_capacity" 2>/dev/null ||
		cat "$NT_CPU/cpu$1/cpufreq/cpuinfo_max_freq" 2>/dev/null || echo 1
}

# the fast cores: within 10% of the best one, so every CPU on a symmetric system
nt_fast() {
	local c s max=0
	for c in $(nt_cpus); do
		s=$(nt_speed "$c")
		[ "$s" -gt "$max" ] && max=$s
	done
	for c in $(nt_cpus); do
		[ $(($(nt_speed "$c") * 10)) -ge $((max * 9)) ] && echo "$c"
	done
}

# $1=all|fast|custom $2=custom CPU list -> CPU numbers (unknown CPUs dropped, nothing left = all)
nt_pick() {
	local c out=
	case "$1" in
		fast) nt_fast; return ;;
		custom) for c in $2; do [ -d "$NT_CPU/cpu$c" ] && out="$out $c"; done ;;
	esac
	if [ -n "$out" ]; then echo $out; else nt_cpus; fi
}

# CPU numbers -> hex mask (first 32 CPUs)
nt_mask() {
	local c m=0
	for c in "$@"; do
		[ "$c" -lt 32 ] && m=$((m | (1 << c)))
	done
	printf '%x\n' "$m"
}

# IRQ numbers of port $1, lowest first (irq_map goes by position): the MSI vectors of its PCI device, else the lines in /proc/interrupts
# naming the port or its device (platform NICs, e.g. ipqess: c080000.ethernet:rxq0)
nt_irqs() {
	local d=/sys/class/net/$1/device
	if [ -d "$d/msi_irqs" ]; then
		ls "$d/msi_irqs" | sort -n
	else
		awk -v p="$1" -v q="$(basename "$(readlink -f "$d")")" \
			'{ n = $NF; sub(/[:-].*/, "", n); if (n == p || n == q) { sub(/:/, "", $1); print $1 } }' /proc/interrupts
	fi
}
