#!/bin/zsh
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="local.workbuddy.qq-agent-gateway.chat-hub"
PORT="3789"
USER_DOMAIN="gui/$(id -u)"

launchctl bootout "$USER_DOMAIN/$LABEL" >/dev/null 2>&1 || true
launchctl bootout "$USER_DOMAIN/local.workbuddy.qq-agent-gateway.qq-runtime" >/dev/null 2>&1 || true

for pid in $(/usr/sbin/lsof -nP -tiTCP:$PORT -sTCP:LISTEN); do
  [[ "$pid" = <2-> ]] || continue
  cmd=$(/bin/ps -ww -p "$pid" -o command=) || continue
  if [[ "$cmd" == "node $PROJECT_DIR/src/server.js" || "$cmd" == */"node $PROJECT_DIR/src/server.js" ]]; then
    kill -TERM "$pid" && echo "Stopped WorkBuddy QQ Agent Gateway on port $PORT."
  fi
done
