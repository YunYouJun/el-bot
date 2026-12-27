#!/bin/sh
# Run on the DSH host. Only the private write socket directory is shared with the bot.
set -eu
base=${DSH_ROOT:-/srv/yunlefun/el-bot-dsh}
service="$base/todo-inbox"
socket="$base/home/.dsh/profiles/cloud/el-bot-qq/inbox-bridge"
image=$(cat "$service/image")
test -n "$image"
test -f "$service/config/binding.json"
test -d "$service/session"
test -d "$socket"
mode=${1:-serve}
set -- --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 --init \
  --pids-limit 64 --memory 192m --cpus 0.35 \
  --mount "type=bind,src=$service/config,dst=/config,readonly" \
  --mount "type=bind,src=$service/session,dst=/session"
case "$mode" in
  serve)
    exec docker run "$@" --detach --restart unless-stopped --name el-bot-todo-inbox \
      --mount "type=bind,src=$socket,dst=/bridge" "$image" serve
    ;;
  login)
    # The SDK listens on 127.0.0.1 only. Forward its loopback port over the operator's SSH session.
    exec docker run "$@" --rm --log-driver none --network host "$image" login
    ;;
  check)
    exec docker run "$@" --rm "$image" check
    ;;
  *)
    echo 'Expected serve, login or check.' >&2
    exit 2
    ;;
esac
