#!/bin/zsh
set -euo pipefail

DRY_RUN=0
ASSUME_YES=0
DELAY_SECONDS=0
REMOVE_SERVICES=1

REMOVE_COLIMA=0
REMOVE_CONTAINER=1
REMOVE_IMAGES=1
REMOVE_VOLUMES=1
EXPLICIT_COLIMA=""
EXPLICIT_CONTAINER=""
EXPLICIT_IMAGES=""
EXPLICIT_VOLUMES=""
LEGACY_KEEP_VM=0
DOCKER_FLAGS_EXPLICIT=0

REMOVE_APP_DATA=1
REMOVE_APP=1
REMOVE_KEYCHAIN=1
REMOVE_CODEBUDDY=0
CODEBUDDY_EXPLICIT=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --yes|-y)
      ASSUME_YES=1
      shift
      ;;
    --delay)
      DELAY_SECONDS="${2:-0}"
      shift 2
      ;;
    --remove-colima)
      EXPLICIT_COLIMA=1
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-colima)
      EXPLICIT_COLIMA=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --remove-container)
      EXPLICIT_CONTAINER=1
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-container)
      EXPLICIT_CONTAINER=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --remove-images)
      EXPLICIT_IMAGES=1
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-images)
      EXPLICIT_IMAGES=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --remove-volumes)
      EXPLICIT_VOLUMES=1
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-volumes)
      EXPLICIT_VOLUMES=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    # Legacy aliases preserved for backward compatibility
    --remove-vm)
      EXPLICIT_COLIMA=1
      EXPLICIT_CONTAINER=1
      EXPLICIT_IMAGES=1
      EXPLICIT_VOLUMES=1
      LEGACY_KEEP_VM=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-vm)
      EXPLICIT_COLIMA=0
      LEGACY_KEEP_VM=1
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --remove-snowluma-only)
      EXPLICIT_COLIMA=0
      EXPLICIT_CONTAINER=1
      EXPLICIT_IMAGES=1
      EXPLICIT_VOLUMES=1
      LEGACY_KEEP_VM=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --keep-snowluma)
      EXPLICIT_CONTAINER=0
      EXPLICIT_IMAGES=0
      EXPLICIT_VOLUMES=0
      DOCKER_FLAGS_EXPLICIT=1
      shift
      ;;
    --remove-app-data)
      REMOVE_APP_DATA=1
      shift
      ;;
    --keep-app-data)
      REMOVE_APP_DATA=0
      shift
      ;;
    --remove-app)
      REMOVE_APP=1
      shift
      ;;
    --keep-app)
      REMOVE_APP=0
      shift
      ;;
    --remove-keychain)
      REMOVE_KEYCHAIN=1
      shift
      ;;
    --keep-keychain)
      REMOVE_KEYCHAIN=0
      shift
      ;;
    --remove-codebuddy)
      REMOVE_CODEBUDDY=1
      CODEBUDDY_EXPLICIT=1
      shift
      ;;
    --keep-codebuddy)
      REMOVE_CODEBUDDY=0
      CODEBUDDY_EXPLICIT=1
      shift
      ;;
    --help|-h)
      cat <<'USAGE'
WorkBuddy QQ Gateway 彻底卸载与空间回收工具
用法: uninstall.command [选项]
  --yes               非交互模式，按选定项直接执行
  --dry-run           仅扫描占用并预览动作，不删除任何文件
  --delay <秒>        等待数秒后再执行（供 App 退出让路）
  --remove-colima / --keep-colima       是否删除整个 Colima(snowluma) 虚拟机磁盘（含全部容器/镜像/数据卷）
  --remove-container / --keep-container 是否删除 snowluma 容器
  --remove-images / --keep-images       是否删除 SnowLuma Docker 镜像（删除镜像会自动要求删除容器）
  --remove-volumes / --keep-volumes     是否删除 SnowLuma 数据卷（删除数据卷会自动要求删除容器）
  --remove-vm / --keep-vm               [兼容别名] 等效于 --remove-colima / 仅保留虚拟机
  --remove-snowluma-only / --keep-snowluma [兼容别名] 删除或保留 snowluma 容器、镜像与数据卷
  --remove-app-data / --keep-app-data   是否删除本地运行数据、Python venv 与缓存
  --remove-app / --keep-app             是否删除应用程序与偏好设置
  --remove-keychain / --keep-keychain   是否删除钥匙串凭据
  --remove-codebuddy / --keep-codebuddy 是否删除 CodeBuddy CLI 与登录态
USAGE
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 1
      ;;
  esac
done

apply_explicit_docker_flags() {
  if [ "$DOCKER_FLAGS_EXPLICIT" = "1" ]; then
    REMOVE_COLIMA="${EXPLICIT_COLIMA:-0}"
    if [ "$LEGACY_KEEP_VM" = "1" ] && [ -z "$EXPLICIT_CONTAINER" ] && [ -z "$EXPLICIT_IMAGES" ] && [ -z "$EXPLICIT_VOLUMES" ]; then
      REMOVE_CONTAINER=0
      REMOVE_IMAGES=0
      REMOVE_VOLUMES=0
    elif [ "$EXPLICIT_CONTAINER" = "0" ] && [ -z "$EXPLICIT_IMAGES" ] && [ -z "$EXPLICIT_VOLUMES" ]; then
      REMOVE_CONTAINER=0
      REMOVE_IMAGES=0
      REMOVE_VOLUMES=0
    else
      REMOVE_CONTAINER="${EXPLICIT_CONTAINER:-1}"
      REMOVE_IMAGES="${EXPLICIT_IMAGES:-1}"
      REMOVE_VOLUMES="${EXPLICIT_VOLUMES:-1}"
    fi
  fi
}

normalize_docker_options() {
  if [ "$REMOVE_COLIMA" = "1" ]; then
    REMOVE_CONTAINER=1
    REMOVE_IMAGES=1
    REMOVE_VOLUMES=1
  elif [ "$REMOVE_IMAGES" = "1" ] || [ "$REMOVE_VOLUMES" = "1" ]; then
    REMOVE_CONTAINER=1
  fi
}

apply_explicit_docker_flags
normalize_docker_options

human_size() {
  local p="$1"
  if [ -e "$p" ]; then
    du -sh "$p" 2>/dev/null | awk '{print $1}'
  else
    echo "0B"
  fi
}

flag_label() {
  if [ "$1" = "1" ]; then
    echo "删除"
  else
    echo "保留"
  fi
}

if [ "$DELAY_SECONDS" -gt 0 ] 2>/dev/null; then
  sleep "$DELAY_SECONDS"
fi

APP_PATH="/Applications/WorkBuddyQQGateway.app"
SUPPORT_DIR="$HOME/Library/Application Support/WorkBuddyQQGateway"
PREFS_PLIST="$HOME/Library/Preferences/local.workbuddy.qq-agent-gateway.plist"
CACHES_DIR="$HOME/Library/Caches/local.workbuddy.qq-agent-gateway"
RUNNER_DIR="$HOME/.workbuddy-qq-gateway"
COLIMA_PROFILE_DIR="$HOME/.colima/snowluma"
COLIMA_LIMA_DIR="$HOME/.colima/_lima/colima-snowluma"
COLIMA_DISK_DIR="$HOME/.colima/_lima/_disks/colima-snowluma"
CODEBUDDY_BIN="$HOME/.local/bin/codebuddy"
CODEBUDDY_HOME="$HOME/.codebuddy"

echo "================================================================"
echo "  WorkBuddy QQ Gateway · 彻底卸载与空间清理工具"
echo "================================================================"
if [ "$DRY_RUN" = "1" ]; then
  echo "  [演练模式 --dry-run] 仅展示待清理项，不会真正删除任何数据。"
fi
echo ""
echo "当前本机占用扫描："
echo "  1. Colima(snowluma) 虚拟机与容器磁盘 :"
echo "     - $COLIMA_DISK_DIR ($(human_size "$COLIMA_DISK_DIR"))"
echo "     - $COLIMA_LIMA_DIR ($(human_size "$COLIMA_LIMA_DIR"))"
echo "     - $COLIMA_PROFILE_DIR ($(human_size "$COLIMA_PROFILE_DIR"))"
echo "  2. 本地运行数据 / Python venv / 缓存  : $SUPPORT_DIR ($(human_size "$SUPPORT_DIR"))"
echo "  3. 应用程序本体                      : $APP_PATH ($(human_size "$APP_PATH"))"
echo "  4. 钥匙串凭据与启动项                : WorkBuddy QQ Gateway + LaunchAgents"
echo "  5. (可选) CodeBuddy CLI 与登录态      : $CODEBUDDY_HOME ($(human_size "$CODEBUDDY_HOME"))"
echo ""
echo "安全承诺：不会删除你导出的 .laodai-persona.json / .tar.gz 备份与「文稿」「桌面」中的文件。"
echo ""

if [ "$ASSUME_YES" != "1" ]; then
  printf "是否确认停止服务并开始卸载上述项目？输入 yes 继续（默认取消）: "
  read -r confirm
  if [ "$confirm" != "yes" ]; then
    echo "已取消卸载。"
    exit 0
  fi

  if [ "$DOCKER_FLAGS_EXPLICIT" = "0" ]; then
    echo ""
    echo "请确认 Colima 与 SnowLuma 容器环境的清理选项："
    printf "  1) 是否删除整个 Colima(snowluma) 虚拟机磁盘（将一并删除内部所有容器、镜像与数据卷）？[y/N]: "
    read -r ans_colima
    case "${ans_colima:-n}" in
      y|Y|yes|YES)
        REMOVE_COLIMA=1
        REMOVE_CONTAINER=1
        REMOVE_IMAGES=1
        REMOVE_VOLUMES=1
        ;;
      *)
        REMOVE_COLIMA=0
        printf "  2) 是否删除 snowluma 容器？[Y/n]: "
        read -r ans_container
        case "${ans_container:-y}" in
          n|N|no|NO)
            REMOVE_CONTAINER=0
            REMOVE_IMAGES=0
            REMOVE_VOLUMES=0
            ;;
          *)
            REMOVE_CONTAINER=1
            printf "  3) 是否删除 SnowLuma Docker 镜像（保留可免去下次重新拉取）？[Y/n]: "
            read -r ans_images
            case "${ans_images:-y}" in
              n|N|no|NO) REMOVE_IMAGES=0 ;;
              *) REMOVE_IMAGES=1 ;;
            esac
            printf "  4) 是否删除 SnowLuma 数据卷（snowluma-data / snowluma-qq-config / snowluma-qq-data，含 QQ 登录凭证）？[Y/n]: "
            read -r ans_volumes
            case "${ans_volumes:-y}" in
              n|N|no|NO) REMOVE_VOLUMES=0 ;;
              *) REMOVE_VOLUMES=1 ;;
            esac
            ;;
        esac
        ;;
    esac
    normalize_docker_options
  fi

  if [ "$CODEBUDDY_EXPLICIT" = "0" ] && { [ -e "$CODEBUDDY_BIN" ] || [ -d "$CODEBUDDY_HOME" ]; }; then
    printf "是否同时删除 CodeBuddy CLI 与登录缓存 (~/.codebuddy)？[y/N]: "
    read -r ans_cb
    case "${ans_cb:-n}" in
      y|Y|yes|YES) REMOVE_CODEBUDDY=1 ;;
      *) REMOVE_CODEBUDDY=0 ;;
    esac
  fi
fi

echo "本次 Colima / SnowLuma 清理计划："
if [ "$REMOVE_COLIMA" = "1" ]; then
  echo "  - Colima 虚拟机 (snowluma) : 删除"
  echo "  - SnowLuma 容器            : 删除（随 Colima 一并删除）"
  echo "  - SnowLuma 镜像            : 删除（随 Colima 一并删除）"
  echo "  - SnowLuma 数据卷          : 删除（随 Colima 一并删除）"
else
  echo "  - Colima 虚拟机 (snowluma) : $(flag_label "$REMOVE_COLIMA")"
  echo "  - SnowLuma 容器            : $(flag_label "$REMOVE_CONTAINER")"
  echo "  - SnowLuma 镜像            : $(flag_label "$REMOVE_IMAGES")"
  echo "  - SnowLuma 数据卷          : $(flag_label "$REMOVE_VOLUMES")"
fi

run_cmd() {
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] $*"
  else
    "$@"
  fi
}

find_bin() {
  local name="$1"
  command -v "$name" 2>/dev/null \
    || ([ -x "/opt/homebrew/bin/$name" ] && echo "/opt/homebrew/bin/$name") \
    || ([ -x "/usr/local/bin/$name" ] && echo "/usr/local/bin/$name") \
    || true
}

echo ""
echo "==> 1/5 正在停止 WorkBuddy QQ Gateway、Hub 网关与 LaunchAgents…"
UID_NUM="$(id -u)"
for label in local.workbuddy.qq-agent-gateway.chat-hub local.workbuddy.qq-agent-gateway.qq-runtime local.workbuddy.qq-agent-gateway.login; do
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] launchctl bootout gui/$UID_NUM/$label"
  else
    /bin/launchctl bootout "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
    /bin/rm -f "$HOME/Library/LaunchAgents/$label.plist"
  fi
done

if [ "$DRY_RUN" != "1" ]; then
  # Gracefully quit App if still open
  /usr/bin/pkill -x "WorkBuddyQQGateway" >/dev/null 2>&1 || true
  # Terminate any local Hub listening on 3789 verified as src/server.js
  for pid in $(/usr/sbin/lsof -nP -tiTCP:3789 -sTCP:LISTEN 2>/dev/null || true); do
    cmd="$(/bin/ps -p "$pid" -o command= 2>/dev/null || true)"
    case "$cmd" in
      *src/server.js*)
        /bin/kill -TERM "$pid" >/dev/null 2>&1 || true
        sleep 1
        /bin/kill -KILL "$pid" >/dev/null 2>&1 || true
        ;;
    esac
  done
  /bin/rm -rf "$RUNNER_DIR"
else
  echo "  [DRY-RUN] 停止 3789 Hub 进程并移除 $RUNNER_DIR"
fi

if [ "$REMOVE_COLIMA" = "1" ]; then
  echo "==> 2/5 正在停止并彻底移除 Colima(snowluma) 虚拟机与容器磁盘…"
  DOCKER_BIN="$(find_bin docker)"
  COLIMA_BIN="$(find_bin colima)"
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] docker --context colima-snowluma stop -t 5 snowluma && rm -f snowluma"
    echo "  [DRY-RUN] docker --context colima-snowluma volume rm -f snowluma-data snowluma-qq-config snowluma-qq-data"
    echo "  [DRY-RUN] docker context rm -f colima-snowluma"
    echo "  [DRY-RUN] colima stop --profile snowluma && colima delete --profile snowluma --force"
    echo "  [DRY-RUN] rm -rf $COLIMA_PROFILE_DIR $COLIMA_LIMA_DIR $COLIMA_DISK_DIR"
  else
    if [ -n "$DOCKER_BIN" ]; then
      "$DOCKER_BIN" --context colima-snowluma stop -t 5 snowluma >/dev/null 2>&1 || true
      "$DOCKER_BIN" --context colima-snowluma rm -f snowluma >/dev/null 2>&1 || true
      "$DOCKER_BIN" --context colima-snowluma volume rm -f snowluma-data snowluma-qq-config snowluma-qq-data >/dev/null 2>&1 || true
      "$DOCKER_BIN" context rm -f colima-snowluma >/dev/null 2>&1 || true
    fi
    if [ -n "$COLIMA_BIN" ]; then
      "$COLIMA_BIN" stop --profile snowluma >/dev/null 2>&1 || true
      "$COLIMA_BIN" delete --profile snowluma --force >/dev/null 2>&1 || true
    fi
    /bin/rm -rf "$COLIMA_PROFILE_DIR" "$COLIMA_LIMA_DIR" "$COLIMA_DISK_DIR"
  fi
elif [ "$REMOVE_CONTAINER" = "1" ]; then
  CLEANUP_PARTS="容器"
  [ "$REMOVE_IMAGES" = "1" ] && CLEANUP_PARTS="${CLEANUP_PARTS}、镜像"
  [ "$REMOVE_VOLUMES" = "1" ] && CLEANUP_PARTS="${CLEANUP_PARTS}、数据卷"
  echo "==> 2/5 正在虚拟机内清理 SnowLuma ${CLEANUP_PARTS}（保留 Colima 虚拟机及其他容器）…"
  DOCKER_BIN="$(find_bin docker)"
  COLIMA_BIN="$(find_bin colima)"
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] 检查 colima-snowluma Docker 守护进程（若未运行则短暂 colima start --profile snowluma，清理后自动 colima stop）"
    echo "  [DRY-RUN] docker --context colima-snowluma inspect -f '{{.Config.Image}}' snowluma"
    echo "  [DRY-RUN] docker --context colima-snowluma stop -t 5 snowluma && docker --context colima-snowluma rm -f snowluma"
    if [ "$REMOVE_VOLUMES" = "1" ]; then
      echo "  [DRY-RUN] docker --context colima-snowluma volume rm -f snowluma-data snowluma-qq-config snowluma-qq-data"
    else
      echo "  [DRY-RUN] 保留 SnowLuma 数据卷 (snowluma-data / snowluma-qq-config / snowluma-qq-data)"
    fi
    if [ "$REMOVE_IMAGES" = "1" ]; then
      echo "  [DRY-RUN] docker --context colima-snowluma rmi -f <SNOWL_IMG 及 *snowluma* 镜像>"
    else
      echo "  [DRY-RUN] 保留 SnowLuma Docker 镜像"
    fi
  else
    if [ -n "$DOCKER_BIN" ]; then
      STARTED_COLIMA_FOR_CLEANUP=0
      if ! "$DOCKER_BIN" --context colima-snowluma info >/dev/null 2>&1; then
        if [ -n "$COLIMA_BIN" ]; then
          echo "  Colima(snowluma) 当前未运行，正在短暂启动以执行清理…"
          if "$COLIMA_BIN" start --profile snowluma >/dev/null 2>&1; then
            STARTED_COLIMA_FOR_CLEANUP=1
          fi
        fi
      fi
      if "$DOCKER_BIN" --context colima-snowluma info >/dev/null 2>&1; then
        SNOWL_IMG="$("$DOCKER_BIN" --context colima-snowluma inspect -f '{{.Config.Image}}' snowluma 2>/dev/null || true)"
        "$DOCKER_BIN" --context colima-snowluma stop -t 5 snowluma >/dev/null 2>&1 || true
        "$DOCKER_BIN" --context colima-snowluma rm -f snowluma >/dev/null 2>&1 || true
        if [ "$REMOVE_VOLUMES" = "1" ]; then
          "$DOCKER_BIN" --context colima-snowluma volume rm -f snowluma-data snowluma-qq-config snowluma-qq-data >/dev/null 2>&1 || true
        fi
        if [ "$REMOVE_IMAGES" = "1" ]; then
          if [ -n "$SNOWL_IMG" ]; then
            "$DOCKER_BIN" --context colima-snowluma rmi -f "$SNOWL_IMG" >/dev/null 2>&1 || true
          fi
          while IFS= read -r img; do
            [ -z "$img" ] && continue
            case "${img:l}" in
              *snowluma*)
                "$DOCKER_BIN" --context colima-snowluma rmi -f "$img" >/dev/null 2>&1 || true
                ;;
            esac
          done < <("$DOCKER_BIN" --context colima-snowluma images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null || true)
        fi
        echo "  已完成 SnowLuma ${CLEANUP_PARTS}清理，Colima 虚拟机及其他容器已保留。"
      else
        echo "  ⚠️ 无法连接 colima-snowluma Docker 上下文，跳过 SnowLuma ${CLEANUP_PARTS}清理。"
      fi
      if [ "$STARTED_COLIMA_FOR_CLEANUP" = "1" ] && [ -n "$COLIMA_BIN" ]; then
        echo "  清理完成，正在停止临时启动的 Colima(snowluma) 虚拟机…"
        "$COLIMA_BIN" stop --profile snowluma >/dev/null 2>&1 || true
      fi
    else
      echo "  ⚠️ 未检测到 docker 命令，跳过 SnowLuma ${CLEANUP_PARTS}清理。"
    fi
  fi
else
  echo "==> 2/5 已跳过 Colima 虚拟机与 SnowLuma 容器/镜像/数据卷（全部保留）"
fi

if [ "$REMOVE_APP_DATA" = "1" ]; then
  echo "==> 3/5 正在清理本地运行数据、Python 虚拟环境与缓存…"
  run_cmd /bin/rm -rf "$SUPPORT_DIR" "$CACHES_DIR"
else
  echo "==> 3/5 已保留本地运行数据（--keep-app-data）"
fi

if [ "$REMOVE_APP" = "1" ]; then
  echo "==> 4/5 正在移除应用程序本体与偏好设置…"
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] 移除 $APP_PATH 与 $PREFS_PLIST"
  else
    if [ -e "$APP_PATH" ]; then
      /bin/rm -rf "$APP_PATH" 2>/dev/null || /usr/bin/osascript -e "do shell script \"rm -rf '$APP_PATH'\" with administrator privileges" >/dev/null 2>&1 || true
    fi
    /bin/rm -f "$PREFS_PLIST"
  fi
else
  echo "==> 4/5 已保留应用程序本体（--keep-app）"
fi

if [ "$REMOVE_KEYCHAIN" = "1" ]; then
  echo "==> 清理 macOS 钥匙串条目（WorkBuddy QQ Gateway）…"
  if [ "$DRY_RUN" = "1" ]; then
    echo "  [DRY-RUN] 删除钥匙串服务 WorkBuddy QQ Gateway 下的所有条目"
  else
    for _ in {1..20}; do
      /usr/bin/security delete-generic-password -s "WorkBuddy QQ Gateway" >/dev/null 2>&1 || break
    done
  fi
fi

if [ "$REMOVE_CODEBUDDY" = "1" ]; then
  echo "==> 5/5 正在移除 CodeBuddy 独立 CLI 与登录缓存…"
  run_cmd /bin/rm -rf "$CODEBUDDY_BIN" "$CODEBUDDY_HOME"
else
  echo "==> 5/5 已保留 CodeBuddy CLI 与登录态"
fi

echo ""
echo "================================================================"
if [ "$DRY_RUN" = "1" ]; then
  echo "  演练完成，以上目录均未删除。"
else
  echo "  ✅ WorkBuddy QQ Gateway 卸载与空间回收已完成！"
fi
echo "================================================================"
