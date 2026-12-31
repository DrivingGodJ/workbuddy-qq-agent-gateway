#!/bin/zsh
# CI only. Test the actual Installer payload and the packaged app-only removal.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted &&
    "${RUNNER_OS:-}" == macOS && "$(uname -m)" == arm64 ]] || exit 2
(( $# == 1 || $# == 2 )) || exit 2
typeset -a editions
typeset -A packages
for file in "$@"; do
  filename="${file:t}"
  edition="${filename%%QQGateway-Installer.pkg}"
  [[ "$edition" == Doubao || "$edition" == WorkBuddy ]] || exit 2
  [[ -f "$file" && ! -e "/Applications/${edition}QQGateway.app" ]] || exit 2
  editions+=("$edition")
  packages[$edition]="$file"
done
(( ${#packages} == ${#editions} )) || exit 2

verify_app() {
  local edition="$1" app="/Applications/${1}QQGateway.app"
  local bundle="local.${edition:l}.qq-agent-gateway"
  [[ "$(/usr/bin/plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == "$bundle" ]]
  [[ -x "$app/Contents/MacOS/${edition}QQGateway" ]]
  [[ -x "$app/Contents/Resources/uninstall.command" ]]
  [[ -f "$app/Contents/Resources/gateway/src/qq/docker-cleanup.js" ]]
  [[ -f "$app/Contents/Resources/gateway/src/qq/turn-dispatch.js" ]]
  /usr/bin/codesign --verify --deep --strict "$app"
}

install_app() {
  sudo -n /usr/sbin/installer -pkg "${packages[$1]}" -target /
  verify_app "$1"
  print "Installed and verified $1"
}

remove_app() {
  local app="/Applications/${1}QQGateway.app"
  verify_app "$1"
  sudo -n /bin/zsh "$app/Contents/Resources/uninstall.command" --yes --remove-app
  [[ ! -e "$app" ]]
  print "Removed $1"
}

for first in "${editions[@]}"; do
  install_app "$first"
  for other in "${editions[@]}"; do
    [[ "$first" != "$other" ]] || continue
    install_app "$other"
  done
  install_app "$first"
  remove_app "$first"
  for other in "${editions[@]}"; do
    [[ "$first" != "$other" ]] || continue
    verify_app "$other"
    remove_app "$other"
  done
done
