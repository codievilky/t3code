#!/bin/bash
set -euo pipefail
umask 077

app=$1
signing_dir=$2
fail() { printf '%s\n' "$*" >&2; exit 1; }
identifier=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
[ "$identifier" = com.t3tools.t3code ] || fail '签名目标不是 T3 Code。'

scratch=$(mktemp -d "${signing_dir%/*}/.signing.XXXXXX")
keychain=''
cleanup() {
  if [ -n "$keychain" ]; then /usr/bin/security lock-keychain "$keychain" >/dev/null 2>&1 || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# The security shell takes the passphrase on stdin instead of exposing it in argv.
security_command() { printf '%s\n' "$1" | /usr/bin/security -qi >/dev/null; }

identity_dir="$signing_dir"
if [ ! -e "$signing_dir" ]; then
  identity_dir="$scratch/identity"
  mkdir "$identity_dir"
  keychain="$identity_dir/nightly.keychain-db"
  passphrase=$(/usr/bin/openssl rand -hex 32)
  printf '%s\n' "$passphrase" > "$identity_dir/passphrase"
  /usr/bin/openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 \
    -subj '/CN=T3 Code Local Nightly' -addext 'basicConstraints=critical,CA:FALSE' \
    -addext 'keyUsage=critical,digitalSignature' -addext 'extendedKeyUsage=codeSigning' \
    -keyout "$scratch/signing.key" -out "$scratch/signing.pem" 2> "$scratch/openssl.log" \
    || fail '无法生成本机 Nightly 签名证书。'
  /usr/bin/openssl pkcs12 -export -inkey "$scratch/signing.key" -in "$scratch/signing.pem" \
    -out "$scratch/signing.p12" -passout fd:3 3<<<"$passphrase"
  security_command "create-keychain -p $passphrase \"$keychain\""
  security_command "import \"$scratch/signing.p12\" -k \"$keychain\" -P $passphrase -T /usr/bin/codesign"
  security_command "set-key-partition-list -S apple-tool:,apple: -s -t private -k $passphrase \"$keychain\""
  /usr/bin/openssl x509 -in "$scratch/signing.pem" -outform DER | /usr/bin/shasum | cut -d ' ' -f 1 \
    > "$identity_dir/fingerprint"
fi

keychain="$identity_dir/nightly.keychain-db"
if [ ! -f "$keychain" ] || [ ! -f "$identity_dir/passphrase" ] || [ ! -f "$identity_dir/fingerprint" ]; then
  fail "本机 Nightly 签名配置不完整：$signing_dir。请恢复原来的签名文件。"
fi
passphrase=$(cat "$identity_dir/passphrase")
fingerprint=$(cat "$identity_dir/fingerprint")
[[ "$passphrase" =~ ^[0-9a-f]{64}$ && "$fingerprint" =~ ^[0-9a-f]{40}$ ]] \
  || fail '本机 Nightly 签名配置无效。'
security_command "unlock-keychain -p $passphrase \"$keychain\""

requirement="identifier \"$identifier\" and certificate leaf = H\"$fingerprint\""
# The packager seals nested code first. Keychain checks the outer app's requirement.
/usr/bin/codesign --force --sign "$fingerprint" --keychain "$keychain" --timestamp=none \
  --preserve-metadata=identifier,entitlements,flags,runtime \
  --requirements "=designated => $requirement" "$app"
/usr/bin/codesign --verify --deep --strict "$app"
/usr/bin/codesign --verify --test-requirement "=$requirement" "$app"

if [ "$identity_dir" != "$signing_dir" ]; then
  /usr/bin/security lock-keychain "$keychain"
  mv "$identity_dir" "$signing_dir"
  keychain=''
fi
