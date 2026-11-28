#!/bin/bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

if [ "$1" = --identity ]; then
  selection=$2
  identities=$(/usr/bin/security find-identity -v -p codesigning | /usr/bin/sed -En \
    's/^[[:space:]]*[0-9]+\) ([0-9A-F]{40}) "(Apple Development|Developer ID Application):.*"$/\1/p')
  if [ -f "$selection" ]; then
    identity=$(cat "$selection")
    [[ "$identity" =~ ^[0-9A-F]{40}$ ]] && grep -Fxq "$identity" <<<"$identities" \
      || fail "找不到配置的 Apple 签名证书，请检查钥匙串和 $selection。"
  else
    identity=$identities
    [ -n "$identity" ] || fail '钥匙串中没有可用的 Apple Development 或 Developer ID Application 签名证书。'
    [[ "$identity" =~ ^[0-9A-F]{40}$ ]] \
      || fail "有多张 Apple 签名证书，请将要使用的证书 SHA-1 写入 $selection。"
  fi
  printf '%s\n' "$identity"
  exit 0
fi

app=$1
identity=$2
[[ "$identity" =~ ^[0-9A-F]{40}$ ]] || fail 'Apple 签名证书 SHA-1 无效。'
identifier=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
[ "$identifier" = com.t3tools.t3code ] || fail '签名目标不是 T3 Code。'

# securityd assigns a Team ID partition only to recognized Apple signing chains.
development='certificate 1[field.1.2.840.113635.100.6.2.1] and certificate leaf[field.1.2.840.113635.100.6.1.12]'
developer_id='certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13]'
requirement="identifier \"$identifier\" and anchor apple generic and ($development or $developer_id) and certificate leaf = H\"$identity\""

/usr/bin/codesign --force --sign "$identity" --timestamp=none \
  --preserve-metadata=identifier,entitlements,flags,runtime "$app"
/usr/bin/codesign --verify --deep --strict "$app"
/usr/bin/codesign --verify --test-requirement "=$requirement" "$app"
team_id=$(/usr/bin/codesign --display --verbose=4 "$app" 2>&1 | /usr/bin/sed -n 's/^TeamIdentifier=//p')
[[ "$team_id" =~ ^[A-Z0-9]{10}$ ]] || fail '签名产物缺少有效的 Apple Team ID。'
printf 'Apple Team ID：%s\n' "$team_id"
