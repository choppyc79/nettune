#!/bin/sh
# test/vm.sh [-k] <24.10|25.12> <pkgdir> - boot a fresh OpenWrt x86-64 in QEMU, install the
# packages in pkgdir and check nettune applies. -k leaves the VM running (ssh -p 2222 root@127.0.0.1,
# LuCI http://127.0.0.1:8080); stop it with: kill $(cat ~/.cache/nettune/vm.pid)
# shellcheck source=test/common.sh
. "$(dirname "$0")/common.sh"
keep=; [ "$1" = -k ] && { keep=1; shift; }
release "$1"
pkgs=$2
ls "$pkgs"/*."$FMT" >/dev/null 2>&1 || die "no .$FMT packages in '$pkgs'"
for p in 2222 8080; do
	ss -ltn | grep -q "[:.]$p " && die "port $p in use (a VM kept with -k?)"
done

run=$NT_CACHE/run pid=$NT_CACHE/vm.pid
gz=$(fetch 'openwrt-.*-x86-64-generic-ext4-combined\.img\.gz') || exit 1
rm -rf "$run" && mkdir -p "$run"
# a fresh disk from the verified image every run; release images carry padding after the
# gzip stream, so gunzip exits 2 for that
gunzip -c "$gz" >"$run/disk.img" 2>/dev/null; [ $? -le 2 ] || die "cannot unpack $gz"

if [ -w /dev/kvm ]; then acc='-accel kvm -cpu host'; else acc='-accel tcg -cpu max'; fi
# eth0 = lan 192.168.1.1 (ssh + LuCI forwarded to localhost), eth1 = wan (QEMU NAT)
# igb: multi-queue Intel NICs (kmod-igb is in the x86 image), so RSS queues, IRQs and XPS are real;
# igb gives a queue per CPU, so auto steering leaves RPS off there; steering=on forces it
# shellcheck disable=SC2086
qemu-system-x86_64 $acc -smp 2 -m 256 -display none -monitor none -serial "file:$run/console.log" \
	-drive "file=$run/disk.img,format=raw,if=virtio" \
	-netdev user,id=lan,net=192.168.1.0/24,host=192.168.1.2,hostfwd=tcp:127.0.0.1:2222-192.168.1.1:22,hostfwd=tcp:127.0.0.1:8080-192.168.1.1:80 \
	-device igb,netdev=lan -netdev user,id=wan -device igb,netdev=wan \
	-daemonize -pidfile "$pid" || die "qemu failed to start"
# dash skips the EXIT trap on a signal, so turn Ctrl-C into an exit
trap 'exit 1' INT TERM
[ -n "$keep" ] || trap 'kill "$(cat "$pid")" 2>/dev/null; rm -f "$pid"' EXIT

vm() { ssh -q -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
	-o ConnectTimeout=5 -o BatchMode=yes root@127.0.0.1 "$@"; }
t0=$(date +%s) wait=${NT_BOOT_WAIT:-300}
until vm true 2>/dev/null; do
	[ $(($(date +%s) - t0)) -ge "$wait" ] && die "no ssh after ${wait}s, console: $run/console.log"
	sleep 5
done
# ssh answers before first-boot setup ends, which can still hold the package lock
until vm 'logread | grep -q "init complete"' 2>/dev/null; do
	[ $(($(date +%s) - t0)) -ge "$wait" ] && die "boot not complete after ${wait}s"
	sleep 2
done
echo "booted $REL in $(($(date +%s) - t0))s"

vm 'rm -rf /tmp/p; mkdir /tmp/p'
for f in "$pkgs"/*."$FMT"; do vm "cat >/tmp/p/${f##*/}" <"$f" || die "copy failed: $f"; done
if [ "$FMT" = apk ]; then i='apk add --allow-untrusted /tmp/p/*.apk'; else i='opkg install /tmp/p/*.ipk'; fi
vm "$i" >"$run/install.log" 2>&1 || { cat "$run/install.log"; die "install failed"; }

n=0
# $1=what $2=got $3=expected
eq() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: $2"; n=$((n + 1)); fi; }
chk() { if vm "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FAIL $1"; n=$((n + 1)); fi; }
chk 'enabled at boot' '/etc/init.d/nettune enabled'
vm '/etc/init.d/nettune restart; sleep 3'
chk 'applied' '[ -f /var/run/nettune.applied ]'
chk 'started logged' 'logread -e nettune | grep -q "nettune.*: started"'
chk 'no errors logged' '! logread -e nettune | grep -iqE "error|fail"'
# run in the VM with p=<port>: true if any of its rx (rps) / tx (xps) queues has a CPU mask
rps="cat /sys/class/net/\$p/queues/rx-*/rps_cpus | tr -d '0,\\n' | grep -q ."
xps="cat /sys/class/net/\$p/queues/tx-*/xps_cpus | tr -d '0,\\n' | grep -q ."
for p in eth0 eth1; do
	chk "auto: no rps on $p (rss queue per cpu)" "p=$p; ! { $rps; }"
	chk "auto: xps on $p" "p=$p; $xps"
done
vm 'uci set nettune.main.steering=on; uci commit nettune; /etc/init.d/nettune restart; sleep 3'
for p in eth0 eth1; do
	chk "on: rps on $p" "p=$p; $rps"
	chk "on: xps on $p" "p=$p; $xps"
done
chk 'rpcd status' 'ubus call luci.nettune status | jsonfilter -e @ >/dev/null'
st() { vm "ubus call luci.nettune status | jsonfilter -e '@.$1'"; }
eq 'nothing pending' "$(st pending)" false
vm 'uci set nettune.main.rfs_flows=1024; uci commit nettune'
eq 'saved but not applied: pending' "$(st pending)" true
vm '/etc/init.d/nettune restart; sleep 3'
eq 'applied: no longer pending' "$(st pending)" false
c=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/cgi-bin/luci/)
case "$c" in 403) c=200 ;; esac
eq 'luci http' "$c" 200
chk 'no cpufreq: governor left alone' 'logread -e nettune | grep -q "governor=none"'
# Save & Apply ($1 = uci set arguments): how many re-applies it caused, waiting up to 10 s for one
saved() {
	vm "b=\$(logread -e nettune | grep -c 'config changed'); uci set $1; uci commit nettune; reload_config
		for i in 1 2 3 4 5 6 7 8 9 10; do sleep 1; [ \$(logread -e nettune | grep -c 'config changed') -gt \$b ] && break; done
		echo \$((\$(logread -e nettune | grep -c 'config changed') - b))"
}
# a change only LuCI reads re-applies nothing; "Do not change" puts OpenWrt's own setting back
# (reload_config sends nothing on its first run, only records the configs to compare with later)
vm 'reload_config; sleep 2'
eq 'update check alone: re-applies' "$(saved nettune.main.update_check=0)" 0
# the look 10 s after the change above is over first
vm 'sleep 12'
eq 'packet steering keep: re-applies' "$(saved nettune.main.packet_steering=keep)" 1
chk 'packet steering keep: OpenWrt setting back' '/etc/init.d/packet_steering enabled'
# per interrupt: eth0's first two on CPU 1 and 0, by position; eth1 is not in the map
b=/etc/hotplug.d/net/40-net-smp-affinity
vm "echo 'echo ran >>/tmp/board' >$b"
vm 'uci set nettune.main.irq=map; uci add_list nettune.main.irq_map=eth0=1,0; uci commit nettune; /etc/init.d/nettune restart; sleep 3'
# shellcheck disable=SC2016
eq 'irq map: eth0' "$(vm '. /usr/share/nettune/lib.sh; for i in $(nt_irqs eth0 | head -n 2); do cat /proc/irq/$i/smp_affinity_list; done | xargs')" '1 0'
chk 'irq map: only eth0 pinned' 'logread -e nettune | grep "eth0: " | tail -n 1 | grep -q "irq=1,0" && ! logread -e nettune | grep "eth1: " | tail -n 1 | grep -q irq='
vm 'ip link add nt0 type bridge; sleep 3; ip link del nt0'
chk 'irq map: board script masked' "[ -c $b ] && [ ! -e /tmp/board ]"
eq 'irq map: rpcd positions' "$(vm "ubus call luci.nettune status | jsonfilter -e '@.ports[0].irqs[0,1].pos' | xargs")" '1 2'
# device and ifup events: a re-apply (and its log line) only when something nettune set has changed
events() { vm "b=\$(logread -e nettune | grep -c 're-applied'); $1; sleep 8; echo \$((\$(logread -e nettune | grep -c 're-applied') - b))"; }
# OpenWrt's packet steering rewrites the masks after each ifup, so off
vm 'uci set nettune.main.packet_steering=off; uci commit nettune; /etc/init.d/nettune restart; ifup wan; sleep 8'
eq 'pppoe-like device keeps appearing: re-applies' "$(events 'for i in 1 2 3; do ip link add nt0 type bridge; sleep 1; ip link del nt0; done')" 0
eq 'ifup, nothing changed: re-applies' "$(events 'ifup wan')" 0
eq 'port opened later: re-applies' "$(events 'ifdown wan; ifdown wan6; sleep 2; /etc/init.d/nettune start; grep -q "^eth1 .*up=0" /var/run/nettune.snap && ifup wan')" 1
# shellcheck disable=SC2016
eq 'ifup, masks lost: re-applies' "$(events 'for q in /sys/class/net/eth1/queues/tx-*/xps_cpus; do echo 0 >$q; done; ifup wan')" 1
chk 'ifup, masks lost: xps back on eth1' "p=eth1; $xps"
# automatic choices, with a stand-in ethtool (eth1 can do 2.5G, eth0 1G) and a slow and a fast CPU
vm 'cat >/usr/sbin/ethtool; chmod +x /usr/sbin/ethtool' <<'EOF'
#!/bin/sh
case "$1" in
	# as ethtool 6.15 prints it, without the "EEE status:" label
	--show-eee) printf 'EEE settings for %s:\n%s\n12 (us)\n' "$2" "$(cat "/tmp/eee.$2" 2>/dev/null || echo 'enabled - active')" ;;
	--set-eee) if [ "$4" = off ]; then echo disabled; else echo 'enabled - active'; fi >"/tmp/eee.$2" ;;
	-a) p=$(cat "/tmp/pause.$2" 2>/dev/null || echo on); printf 'Autonegotiate:\ton\nRX:\t%s\nTX:\t%s\n' "$p" "$p" ;;
	# /tmp/stubborn: a driver that takes the setting, drops the link and keeps neither
	-A) echo "$2" >>/tmp/sets; [ -e /tmp/stubborn ] || echo "$6" >"/tmp/pause.$2" ;;
	-*) ;;
	*) m='100baseT/Full 1000baseT/Full'; [ "$1" = eth1 ] && m="$m 2500baseT/X"
		printf '\tSupported link modes:   %s\n\tSupported pause frame use: No\n' "$m" ;;
esac
EOF
vm 'mkdir -p /tmp/cpu/cpu0 /tmp/cpu/cpu1; echo 400 >/tmp/cpu/cpu0/cpu_capacity; echo 1024 >/tmp/cpu/cpu1/cpu_capacity
	sed -i "s|^NT_CPU=.*|NT_CPU=/tmp/cpu|" /usr/share/nettune/lib.sh
	uci set nettune.main.irq=auto; uci set nettune.main.eee=keep; uci set nettune.main.pause=auto; uci commit nettune
	reload_config; /etc/init.d/nettune restart; sleep 3'
nic() { vm "for p in eth0 eth1; do ethtool $1 \$p; done | awk '/$2/ { print \$NF }' | xargs"; }
# shellcheck disable=SC2016
eee() { vm 'for p in eth0 eth1; do ethtool --show-eee $p; done | grep -oE "enabled|disabled" | xargs'; }
eq 'eee default: as the firmware has it' "$(eee)" 'enabled enabled'
vm 'uci set nettune.main.eee=off; uci set nettune.main.nic_ports=eth1; uci commit nettune; /etc/init.d/nettune start; sleep 3'
eq 'eee off: only on the chosen port' "$(eee)" 'enabled disabled'
vm 'uci set nettune.main.nic_ports=eth0; uci commit nettune; /etc/init.d/nettune start; sleep 3'
eq 'eee off: back on the port no longer chosen' "$(eee)" 'disabled enabled'
vm 'uci -q delete nettune.main.nic_ports; uci commit nettune; /etc/init.d/nettune start; sleep 3'
vm 'uci set nettune.main.eee=auto; uci commit nettune; /etc/init.d/nettune start; sleep 3'
eq 'eee auto, from older builds: as the firmware has it' "$(eee)" 'enabled enabled'
vm 'uci set nettune.main.eee=off; uci commit nettune; /etc/init.d/nettune start; sleep 3'
eq 'auto pause: left alone without a shaper' "$(nic -a RX)" 'on on'
chk 'auto irq: pin' 'logread -e nettune | tail -n 1 | grep -qF "irq=auto(pin)"'
# shellcheck disable=SC2016
eq 'auto irq: all on the fast core' "$(vm '. /usr/share/nettune/lib.sh; for i in $(nt_irqs eth0) $(nt_irqs eth1); do cat /proc/irq/$i/smp_affinity_list 2>/dev/null; done | sort -u | xargs')" 1
eq 'auto, nothing changed: re-applies' "$(events 'ip link add nt0 type bridge; sleep 1; ip link del nt0; ifup wan')" 0
vm 'cat >/usr/sbin/tc; chmod +x /usr/sbin/tc' <<'EOF'
#!/bin/sh
cat <<'EOT'
qdisc noqueue 0: dev lo root refcnt 2
qdisc mq 0: dev eth0 root
qdisc fq_codel 0: dev eth0 parent :1 limit 10240p flows 1024 quantum 1514 target 5ms interval 100ms memory_limit 4Mb ecn drop_batch 64
qdisc fq_codel 0: dev eth1 root refcnt 2 limit 10240p flows 1024 quantum 1522 target 5ms interval 100ms memory_limit 4Mb ecn drop_batch 64
qdisc noqueue 0: dev br-lan root refcnt 2
qdisc fq_codel 0: dev ifb-dns root refcnt 2 limit 10240p flows 1024 quantum 1514 target 5ms interval 100ms memory_limit 4Mb ecn drop_batch 64
qdisc clsact ffff: dev pppoe-wan parent ffff:fff1
EOT
cat /tmp/shaper 2>/dev/null
EOF
eq 'auto pause: default qdiscs are no shaper' "$(events 'ifup wan; sleep 8')" 0
vm 'echo "qdisc cake 8070: dev pppoe-wan root refcnt 2 bandwidth 850Mbit diffserv8 dual-srchost nat wash no-ack-filter split-gso rtt 100ms noatm overhead 46 mpu 84 memlimit 32Mb" >/tmp/shaper; ifup wan; sleep 20'
eq 'auto pause: off with a shaper' "$(nic -a RX)" 'off off'
eq 'auto pause: shaper gone with the link: re-applies' "$(events 'rm /tmp/shaper; ifup wan; sleep 12')" 0
eq 'auto pause: still off' "$(nic -a RX)" 'off off'
vm '/etc/init.d/nettune start; sleep 3'
eq 'auto pause: back on Apply without a shaper' "$(nic -a RX)" 'on on'
# a port already at pause off, and a driver that does not keep it: no re-apply, no link drop per event
vm 'touch /tmp/stubborn; echo off >/tmp/pause.eth1; echo "qdisc htb 1: dev pppoe-wan root" >/tmp/shaper; : >/tmp/sets; /etc/init.d/nettune start; sleep 3'
eq 'pause not kept: one try on Apply' "$(vm 'xargs </tmp/sets')" eth0
eq 'pause not kept, shaper comes and goes: re-applies' "$(events 'for i in 1 2; do rm -f /tmp/shaper; ifup wan; sleep 13; echo "qdisc htb 1: dev pppoe-wan root" >/tmp/shaper; ifup wan; sleep 13; done')" 0
# shellcheck disable=SC2016
eq 'pause not kept, forced re-apply: no new try' "$(vm 'for q in /sys/class/net/eth0/queues/tx-*/xps_cpus; do echo 0 >$q; done; NT_WHY=test /etc/init.d/nettune reload; xargs </tmp/sets')" eth0
hl() { vm "ubus call luci.nettune health | jsonfilter -e '@.$1' | xargs"; }
eq 'health: pause set and now, eth0 does not keep it' "$(hl 'ports[*].pause.want') $(hl 'ports[*].pause.now')" 'off off on off'
eq 'health: a line per CPU' "$(hl 'cpus[*].id')" '0 1'
chk 'health: counters' "ubus call luci.nettune health | jsonfilter -e '@.conns_max' -e '@.cpus[0].total' -e '@.cpus[1].packets' | grep -c '^[0-9][0-9]*\$' | grep -qx 3"
eq 'status: rfs flows as on the port' "$(st 'ports[0].rfs')" "$(vm 'cat /sys/class/net/eth0/queues/rx-0/rps_flow_cnt')"
for a in 'check_off 0' 'check_on 1'; do
	vm "ubus call luci.nettune service '{\"action\":\"${a% *}\"}'" >/dev/null
	eq "update check: ${a% *}" "$(vm 'uci -q get nettune.main.update_check; uci -q changes nettune')" "${a#* }"
done
vm 'rm -f /tmp/stubborn /tmp/shaper /tmp/pause.eth1'
vm 'ifdown wan; ifdown wan6; sleep 2; echo off >/tmp/pause.eth1; echo "qdisc htb 1: dev x root" >/tmp/shaper; : >/tmp/sets; /etc/init.d/nettune start; sleep 3'
chk 'pause reads off without a link: still set' 'grep -q eth1 /tmp/sets'
vm 'rm -f /tmp/shaper /tmp/pause.eth1; ifup wan; ifup wan6; sleep 8; /etc/init.d/nettune start; sleep 3'
vm 'uci set nettune.main.link_speed=2500; uci commit nettune; /etc/init.d/nettune restart; sleep 3'
eq 'fixed speed: only on the port that can do it' "$(vm "uci show network | sed -n \"s/.*\\.speed='\\(.*\\)'/\\1/p\" | xargs; sed -n 's/^#link \\([^ ]*\\) .*/\\1/p' /etc/nettune.state | xargs")" "2500
eth1"
vm 'uci set nettune.main.link_speed=keep; uci set nettune.main.irq=map; uci commit nettune; /etc/init.d/nettune restart; sleep 3'
chk 'automatic speed: limit removed' '! uci show network | grep -q "\.speed="'
vm 'NT_WHY=test /etc/init.d/nettune stop; ip link add nt0 type bridge; sleep 3; ip link del nt0'
chk 'restore: board script back in use' "[ -f $b ] && grep -q ran $b && [ -s /tmp/board ]"
vm "rm -f $b /tmp/board; /etc/init.d/nettune start; sleep 3; NT_WHY=test /etc/init.d/nettune stop"
chk 'restore' '[ ! -f /var/run/nettune.applied ] && [ ! -f /etc/nettune.state ] && logread -e nettune | tail -n 1 | grep -q "stopped (test)"'
eq 'restore: eee back on' "$(eee)" 'enabled enabled'
[ $n = 0 ] || vm 'logread -e nettune' | tail -n 20
echo "$REL: $n failed"
exit $n
