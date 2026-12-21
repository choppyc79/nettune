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
c=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/cgi-bin/luci/)
case "$c" in 200|403) echo "ok   luci http $c" ;; *) echo "FAIL luci http $c"; n=$((n + 1)) ;; esac
# Save & Apply ($1 = uci set arguments): how many re-applies it caused, waiting up to 10 s for one
saved() {
	vm "b=\$(logread -e nettune | grep -c 'config changed'); uci set $1; uci commit nettune; reload_config
		for i in 1 2 3 4 5 6 7 8 9 10; do sleep 1; [ \$(logread -e nettune | grep -c 'config changed') -gt \$b ] && break; done
		echo \$((\$(logread -e nettune | grep -c 'config changed') - b))"
}
# a change only LuCI reads re-applies nothing; "Do not change" puts OpenWrt's own setting back
# (reload_config sends nothing on its first run, only records the configs to compare with later)
vm 'reload_config; sleep 2'
r=$(saved nettune.main.update_check=0)
if [ "$r" = 0 ]; then echo "ok   update check alone: no re-apply"; else echo "FAIL update check alone: $r re-applies"; n=$((n + 1)); fi
r=$(saved nettune.main.packet_steering=keep)
if [ "$r" = 1 ]; then echo "ok   packet steering keep: re-applied"; else echo "FAIL packet steering keep: $r re-applies"; n=$((n + 1)); fi
chk 'packet steering keep: OpenWrt setting back' '/etc/init.d/packet_steering enabled'
vm 'NT_WHY=test /etc/init.d/nettune stop'
chk 'restore' '[ ! -f /var/run/nettune.applied ] && [ ! -f /etc/nettune.state ] && logread -e nettune | tail -n 1 | grep -q "stopped (test)"'
[ $n = 0 ] || vm 'logread -e nettune' | tail -n 20
echo "$REL: $n failed"
exit $n
