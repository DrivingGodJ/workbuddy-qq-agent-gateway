#!/bin/zsh
# Single-item removal verifies labels, mounts, immutable container ID and image references.
set -eu
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
unset COLIMA_HOME COLIMA_PROFILE DOCKER_HOST DOCKER_CONFIG DOCKER_CONTEXT LIMA_HOME
container=0 volumes=0 images=0 vm=0 acknowledge=0 appdata=0 app=0 prefs=0 keychain=0 yes=0 dry=0
codebuddy=0
wait_pid="" helper="" delay=0 stop_idle=0
if (( $# == 0 )); then app=1; fi
while (( $# )); do
  case "$1" in
    --yes) yes=1 ;;
    --delay) shift; delay="$1" ;;
    --wait-pid) shift; wait_pid="$1" ;;
    --docker-helper) shift; helper="$1" ;;
    --dry-run) dry=1 ;;
    --stop-idle-vm) stop_idle=1 ;;
    --remove-container) container=1 ;;
    --remove-volumes) volumes=1; container=1 ;;
    --remove-images) images=1; container=1 ;;
    --remove-codebuddy) codebuddy=1 ;;
    --remove-snowluma-only) container=1; volumes=1; images=1 ;;
    --remove-colima|--remove-vm) vm=1; images=1; volumes=1; container=1 ;;
    --acknowledge-shared-vm) acknowledge=1 ;;
    --remove-app-data) appdata=1 ;;
    --remove-app) app=1 ;;
    --remove-preferences) prefs=1 ;;
    --remove-keychain) keychain=1 ;;
    --keep-*) ;;
    *) echo "不支持此卸载选项 $1"; exit 2 ;;
  esac
  shift
done
[[ "$HOME" = /* && "$HOME" != / && "$delay" = <-> ]] || exit 2
[[ -z "$wait_pid" || "$wait_pid" = <1-> ]] || exit 2
echo "WB 版 QQ 网关清理计划（1 表示移除，0 表示保留）"
echo "应用 $app  偏好设置 $prefs  工作区及应用数据 $appdata  钥匙串 $keychain"
echo "QQ 容器 $container  QQ 数据卷 $volumes  镜像 $images  整个 snowluma 虚拟机 $vm"
if (( vm )); then
  echo "警告：将删除整个 snowluma 虚拟机，包含豆包版和其他应用在里面的所有数据。"
fi
echo "CodeBuddy CLI 与个人登录和会话 $codebuddy"
if (( dry )); then exit 0; fi
if (( !codebuddy && !app && !prefs && !appdata && !keychain && !container )); then exit 0; fi
if (( vm && !acknowledge )); then
  if (( yes )); then echo "未确认删除共享虚拟机，已取消。"; exit 2; fi
  read "answer?删除整个共享虚拟机请输入 DELETE-VM > "
  [[ "$answer" = DELETE-VM ]] || exit 0
elif (( !yes )); then
  read "answer?确认请输入 REMOVE > "
  [[ "$answer" = REMOVE ]] || exit 0
fi
if [[ -n "$wait_pid" ]]; then
  for i in {1..120}; do
    kill -0 "$wait_pid" 2>/dev/null || break
    sleep 1
  done
  if kill -0 "$wait_pid" 2>/dev/null; then echo "网关尚未退出，已取消清理。"; exit 1; fi
fi
if (( delay )); then sleep "$delay"; fi
bundle=/Applications/WorkBuddyQQGateway.app
if (( app )) && [[ -e "$bundle" ]]; then
  identifier=$(/usr/bin/plutil -extract CFBundleIdentifier raw "$bundle/Contents/Info.plist" 2>/dev/null || true)
  [[ "$identifier" = local.workbuddy.qq-agent-gateway && ! -L "$bundle" ]] || { echo "应用归属不符，已停止。"; exit 1; }
fi
if (( vm )); then
  if [[ -e "/Applications/DoubaoQQGateway.app" || -d "$HOME/Library/Application Support/DoubaoQQGateway" ]]; then
    echo "检测到另一版网关，请保留共享虚拟机，单独清理本版容器和数据卷。"; exit 1
  fi
  if ! others=$(docker --context colima-snowluma ps -a --format '{{.Names}}'); then
    echo "无法核验虚拟机，请先启动 Colima 后重新扫描。"; exit 1
  fi
  for item in "${(@f)others}"; do
    [[ -z "$item" || "$item" = snowluma ]] || { echo "另有容器 $item，请保留共享虚拟机。"; exit 1; }
  done
  colima delete --profile snowluma --force --data
elif (( container )); then
  if [[ -z "$helper" ]]; then
    for candidate in "${0:A:h}/gateway/src/qq/docker-cleanup.js" "${0:A:h}/../../../src/qq/docker-cleanup.js" "$bundle/Contents/Resources/gateway/src/qq/docker-cleanup.js"; do
      if [[ -f "$candidate" ]]; then helper="$candidate"; break; fi
    done
  fi
  [[ -f "$helper" ]] || { echo "缺少容器清理组件，请修复安装后再试。"; exit 1; }
  flags=(--apply --remove-container)
  if (( volumes )); then flags+=(--remove-volumes); fi
  if (( images )); then flags+=(--remove-images); fi
  node "$helper" "${flags[@]}"
  if (( stop_idle )) && running=$(docker --context colima-snowluma ps -q) && [[ -z "$running" ]] &&
      ! /usr/bin/pgrep -f '/(WorkBuddy|Doubao)QQGateway[.]app/Contents/MacOS/(WorkBuddy|Doubao)QQGateway( |$)' >/dev/null; then
    colima stop --profile snowluma || echo "无法停止空闲的 Colima，请手动检查。"
  fi
fi
for suffix in login chat-hub qq-runtime; do
  label="local.workbuddy.qq-agent-gateway.$suffix"
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  if (( app )); then /bin/rm -f "$HOME/Library/LaunchAgents/$label.plist"; fi
done
if (( appdata )); then
  /bin/rm -rf "$HOME/Library/Application Support/WorkBuddyQQGateway" "$HOME/Library/Caches/local.workbuddy.qq-agent-gateway"
fi
if (( keychain )); then
  for i in {1..20}; do
    /usr/bin/security delete-generic-password -s "WorkBuddy QQ Gateway" 2>/dev/null || break
  done
fi
if (( prefs )); then
  /bin/rm -f "$HOME/Library/Preferences/local.workbuddy.qq-agent-gateway.plist"
  /bin/rm -rf "$HOME/.workbuddy-qq-gateway"
fi
if (( codebuddy )); then
  /bin/rm -rf "$HOME/.local/bin/codebuddy" "$HOME/.codebuddy"
fi
if (( app )) && [[ -d "$bundle" && ! -L "$bundle" ]]; then
  if [[ -w "$bundle" && -w /Applications ]]; then
    /bin/rm -rf "$bundle"
  else
    /usr/bin/osascript -e 'do shell script "/bin/rm -rf /Applications/WorkBuddyQQGateway.app" with administrator privileges'
  fi
fi
echo "WB 版网关清理完成。"
