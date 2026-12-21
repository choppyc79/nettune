#!/bin/sh
# test/msgcheck.sh <msgfile> - commit message rules: package prefix and sign-off
m=$(grep -v '^#' "$1")
s=$(printf '%s\n' "$m" | sed -n 1p)
printf '%s\n' "$s" | grep -qE '^(Revert ")?(nettune|luci-app-nettune|ci|docs): .' \
	|| { echo "msgcheck: subject needs a prefix (nettune: luci-app-nettune: ci: docs:): $s"; exit 1; }
printf '%s\n' "$m" | grep -qE '^Signed-off-by: .+ <.+>$' \
	|| { echo "msgcheck: missing Signed-off-by (git commit -s)"; exit 1; }
