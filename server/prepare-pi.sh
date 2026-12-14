set -eu
cd "$(dirname "$0")"
if [ -f moon.work ] && ! grep -Fq '".pi/' moon.work; then exit 0; fi
revision=$(cat pi-revision)
dir=".pi/$revision"
if [ ! -f "$dir/moon.mod" ]; then
  git init -q "$dir"
  git -C "$dir" fetch --depth=1 https://github.com/kkkiio/pi.mbt.git "$revision"
  git -C "$dir" checkout -q --detach "$revision"
fi
test "$(git -C "$dir" rev-parse HEAD)" = "$revision"
printf 'members = [\n  ".",\n  "%s",\n]\n' "$dir" >moon.work
