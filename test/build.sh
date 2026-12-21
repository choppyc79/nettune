#!/bin/sh
# test/build.sh <24.10|25.12> - build nettune + luci-app-nettune with the release SDK, as repo.yml does
# unsigned (the SDK makes its own key); prints the directory holding the packages
# shellcheck source=test/common.sh
. "$(dirname "$0")/common.sh"
release "$1"
sdk=$NT_CACHE/sdk-$REL out=$NT_CACHE/out/$FMT
if [ ! -x "$sdk/scripts/feeds" ]; then
	tar=$(fetch 'openwrt-sdk-.*\.tar\.zst') || exit 1
	rm -rf "$sdk"; mkdir -p "$sdk"
	tar --zstd -xf "$tar" -C "$sdk" --strip-components=1 || die "SDK unpack failed"
fi
cd "$sdk" || exit 1
grep -vE 'packages|routing|telephony|video' feeds.conf.default >feeds.conf
echo "src-link nettune $REPO" >>feeds.conf
{
	./scripts/feeds update -a && ./scripts/feeds install -p nettune nettune luci-app-nettune &&
	make defconfig </dev/null &&
	make package/nettune/clean package/luci-app-nettune/clean </dev/null &&
	make package/nettune/compile package/luci-app-nettune/compile -j"$(nproc)" </dev/null
} >"$NT_CACHE/build-$REL.log" 2>&1 || die "build failed, see $NT_CACHE/build-$REL.log"
rm -rf "$out" && mkdir -p "$out"
find bin/packages -name "*nettune*.$FMT" -exec cp {} "$out/" \;
ls "$out"/nettune*."$FMT" >/dev/null 2>&1 || die "no nettune package built"
echo "$out"
