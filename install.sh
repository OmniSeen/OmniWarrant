#!/bin/sh
# Install the standalone OmniWarrant release. No runtime, sudo, or shell-profile edits.
# Pentests need Docker: if it is missing, this prints where to get it. It never
# downloads or installs Docker.
set -eu

# The GitHub repository whose releases this installs, written owner/name. It is empty until OmniWarrant publishes
# a release, and while it is empty the installer stops before it downloads anything.
release_repository=''

# The Ed25519 public keys that sign OmniWarrant releases, base64 DER, separated by spaces: the same keys as
# RELEASE_KEYS in src/shared/identity.ts (tests/identity.test.ts fails if the two differ). The checksum published
# beside an archive only shows that the download is whole, and whoever can replace the archive can replace the
# checksum too. The signature is what shows that OmniWarrant published it, so nothing is installed unless one of
# these keys signed it, and while the list is empty the installer stops before it downloads anything. Fill in the
# repository only together with at least one key.
release_keys=''

# Checking a signature needs an openssl that supports Ed25519: OpenSSL 3.0 or newer. The one macOS ships (LibreSSL)
# does not. Homebrew's OpenSSL 3 is kept off PATH, so a Mac is also searched in these places.
brew_openssl='/opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl'
# Test vector 2 of RFC 8032 section 7.1: a public key, the one-byte message "r" and its signature. An openssl that
# cannot accept this signature, or that accepts it for another message, is not used to check a release.
selftest_key='MCowBQYDK2VwAyEAPUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw='
selftest_signature='kqAJqfDUyrhyDoILX2QlQKKye1QWUD+Ps3YiI+vbadoIWsHkPhWZbkWPNhPQ8R2MOHsurrQwKu6wDSkWErsMAA=='

fail() { printf 'OmniWarrant: %s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' 'Usage: install.sh [--version 2.1.1] [--install-dir /absolute/path]' \
    'Defaults: version 2.1.1, installation in $HOME/.local/bin.'
}
cleanup() {
  [ -z "${work:-}" ] || rm -rf "$work"
  [ -z "${pending:-}" ] || rm -f "$pending"
}
# Any Docker runtime pentests can use: Docker Desktop, OrbStack, Colima or a docker CLI.
docker_present() {
  command -v docker >/dev/null 2>&1 || command -v colima >/dev/null 2>&1 \
    || [ -d /Applications/Docker.app ] || [ -d /Applications/OrbStack.app ]
}
docker_note() {
  docker_present && return 0
  printf '\nPentests run in a Docker sandbox, and Docker is not installed.\n'
  printf '%s\n' 'Get Docker when you want to run one: https://docs.docker.com/get-started/get-docker/'
}
download() {
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 \
    --connect-timeout 15 --max-time 300 --retry 3 -fsSL "$1" -o "$2"
}
# Succeeds when the Ed25519 public key $2 (base64 DER) made the signature $4 (base64) of the file $3, as the openssl $1
# sees it. The scratch files go in $work.
signed_by() {
  printf '%s\n%s\n%s\n' '-----BEGIN PUBLIC KEY-----' "$2" '-----END PUBLIC KEY-----' > "$work/signing-key.pem" || return 1
  printf '%s\n' "$4" | "$1" base64 -d -A > "$work/signature.bin" 2>/dev/null || return 1
  "$1" pkeyutl -verify -pubin -inkey "$work/signing-key.pem" -rawin -in "$3" -sigfile "$work/signature.bin" >/dev/null 2>&1
}
# Sets openssl_bin to the first openssl that checks Ed25519 signatures, and succeeds, or fails when there is none. An
# openssl qualifies when it accepts the test vector and refuses it for another message.
find_openssl() {
  printf r > "$work/selftest-message" && printf q > "$work/selftest-other" || return 1
  candidates=openssl
  [ "$platform" != darwin ] || candidates="$candidates $brew_openssl"
  for candidate in $candidates; do
    found=$(command -v "$candidate" 2>/dev/null) || continue
    if signed_by "$found" "$selftest_key" "$work/selftest-message" "$selftest_signature" \
      && ! signed_by "$found" "$selftest_key" "$work/selftest-other" "$selftest_signature"; then
      openssl_bin=$found
      return 0
    fi
  done
  return 1
}
main() {
  version=2.1.1
  install_dir=${HOME:?HOME must be set}/.local/bin
  work=
  pending=
  openssl_bin=
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --version) [ "$#" -ge 2 ] || fail '--version requires a value'; version=${2#v}; shift 2 ;;
      --install-dir) [ "$#" -ge 2 ] || fail '--install-dir requires a value'; install_dir=$2; shift 2 ;;
      -h|--help) usage; return ;;
      *) fail "Unknown option: $1" ;;
    esac
  done
  [ -n "$release_repository" ] \
    || fail 'No release has been published yet, so there is nothing to install and nothing was downloaded. To run OmniWarrant today, use a copy of the source (see Development in the README).'
  # A release is installed only when one of these keys signed it, so without a usable key nothing is downloaded.
  [ -n "$release_keys" ] \
    || fail 'This installer has no OmniWarrant release signing key, so it could not check a download, and nothing was downloaded. To run OmniWarrant today, use a copy of the source (see Development in the README).'
  printf '%s\n' $release_keys | awk 'length($0) != 60 || $0 !~ "^MCowBQYDK2VwAyEA[A-Za-z0-9+/]+=$" {bad = 1} END {exit (bad || NR == 0)}' \
    || fail 'The release signing key built into this installer is not an Ed25519 public key, and nothing was downloaded.'
  # Release names become URL and archive path components; accept stable v2+ only.
  printf '%s\n' "$version" | awk -F. 'NF != 3 || $1 !~ /^[0-9]+$/ || $2 !~ /^[0-9]+$/ || $3 !~ /^[0-9]+$/ || $1 < 2 {exit 1} END {if (NR != 1) exit 1}' \
    || fail 'Use a stable version such as 2.1.1 (v2 or newer).'
  case "$install_dir" in /*) ;; *) fail '--install-dir must be an absolute path' ;; esac
  case "$(uname -s)" in
    Darwin) platform=darwin ;;
    Linux) platform=linux ;;
    *) fail 'This installer supports macOS and Linux. For Windows, download the ZIP from GitHub Releases.' ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) fail 'Unsupported processor. Supported architectures: ARM64 and x64.' ;;
  esac
  if [ "$platform" = linux ] && command -v ldd >/dev/null 2>&1; then
    if ldd --version 2>&1 | grep -qi musl; then
      fail 'These Linux downloads require glibc; Alpine/musl is not supported.'
    fi
  fi
  for tool in curl tar mktemp mkdir chmod mv rm; do
    command -v "$tool" >/dev/null 2>&1 || fail "Required system tool not found: $tool"
  done
  if command -v sha256sum >/dev/null 2>&1; then hash_tool=sha256sum
  elif command -v shasum >/dev/null 2>&1; then hash_tool=shasum
  else fail 'SHA-256 verification requires sha256sum or shasum.'; fi
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  work=$(mktemp -d "${TMPDIR:-/tmp}/omniwarrant-install.XXXXXX")
  # Find out before anything is downloaded whether this computer can check the signature.
  if ! find_openssl; then
    case "$platform" in
      darwin) get_openssl='on macOS: brew install openssl@3' ;;
      *) get_openssl='on Linux: update your openssl package' ;;
    esac
    if command -v openssl >/dev/null 2>&1; then
      fail "The openssl on this computer ($(openssl version 2>/dev/null || printf 'version unknown')) cannot check Ed25519 signatures, and OmniWarrant installs only a release whose signature it has checked, so nothing was downloaded. Get OpenSSL 3 or newer ($get_openssl), then run this installer again."
    fi
    fail "OpenSSL 3 or newer is needed to check the release signature, and openssl was not found, so nothing was downloaded. Install it ($get_openssl), then run this installer again."
  fi
  name="omniwarrant-$version-$platform-$arch"
  archive="$name.tar.gz"
  base="https://github.com/$release_repository/releases/download/v$version"
  printf 'Downloading OmniWarrant %s for %s-%s…\n' "$version" "$platform" "$arch"
  download "$base/$archive?download=1" "$work/$archive" \
    || fail "Could not download v$version for $platform-$arch. Check your connection and that this version is published at https://github.com/$release_repository/releases. Draft releases are not installable."
  download "$base/$archive.sha256?download=1" "$work/checksum" || fail 'Could not download the release checksum; nothing was installed.'
  expected=$(awk -v file="$archive" 'NR == 1 && NF == 2 && $2 == file && length($1) == 64 && $1 !~ /[^0-9a-f]/ {hash=$1} END {if(NR != 1 || hash == "") exit 1; print hash}' "$work/checksum") \
    || fail 'Invalid release checksum file; nothing was installed.'
  if [ "$hash_tool" = sha256sum ]; then actual=$(sha256sum "$work/$archive")
  else actual=$(shasum -a 256 "$work/$archive"); fi
  actual=${actual%% *}
  [ "$actual" = "$expected" ] || fail 'Checksum mismatch; nothing was installed.'
  # The checksum came from the same place as the archive, so it only catches a damaged download. The signature is
  # what shows that OmniWarrant published the archive: it covers the archive's name and SHA-256 (the same two lines
  # scripts/sign-release.ts signs), and nothing is unpacked before it has been checked.
  download "$base/$archive.sig?download=1" "$work/signature" \
    || fail "This release has no OmniWarrant signature ($archive.sig could not be downloaded), so nothing was installed. A release that is not signed is never installed."
  signature=$(awk 'NR == 1 && NF == 1 && length($1) == 88 && $1 ~ "^[A-Za-z0-9+/]+==$" {text=$1} END {if (NR != 1 || text == "") exit 1; print text}' "$work/signature") \
    || fail 'Invalid release signature file; nothing was installed.'
  printf '%s\n%s\n' "$archive" "$actual" > "$work/signed-message"
  signed=
  for key in $release_keys; do
    if signed_by "$openssl_bin" "$key" "$work/signed-message" "$signature"; then signed=1; break; fi
  done
  [ -n "$signed" ] || fail 'The download is not signed by OmniWarrant, so nothing was installed.'
  printf 'Checked the SHA-256 and the OmniWarrant signature of %s.\n' "$archive"
  # Stream only known members to files we create. Never extract archive paths to disk.
  tar -xOzf "$work/$archive" "$name/omniwarrant" > "$work/omniwarrant" \
    || fail 'The release archive is missing the executable.'
  [ -s "$work/omniwarrant" ] || fail 'The release executable is empty.'
  for notice in LICENSE THIRD_PARTY_NOTICES.md BUN-LICENSE.md FONT-LICENSE.txt DEPENDENCY-LICENSES.txt; do
    tar -xOzf "$work/$archive" "$name/$notice" > "$work/$notice" \
      || fail "The release archive is missing $notice."
  done
  mkdir -p "$install_dir"
  [ ! -d "$install_dir/omniwarrant" ] || fail 'The destination omniwarrant is a directory.'
  notices="$install_dir/omniwarrant-licenses"
  [ ! -L "$notices" ] || fail 'The license directory must not be a symlink.'
  mkdir -p "$notices"
  for notice in LICENSE THIRD_PARTY_NOTICES.md BUN-LICENSE.md FONT-LICENSE.txt DEPENDENCY-LICENSES.txt; do
    [ ! -d "$notices/$notice" ] || fail 'A license destination is a directory.'
    mv -f "$work/$notice" "$notices/$notice"
  done
  # Stage on the destination filesystem, then replace atomically (safe for upgrades).
  pending=$(mktemp "$install_dir/.omniwarrant.XXXXXX")
  cat "$work/omniwarrant" > "$pending"
  chmod 755 "$pending"
  mv -f "$pending" "$install_dir/omniwarrant"
  pending=
  printf 'Installed OmniWarrant %s to %s/omniwarrant\n' "$version" "$install_dir"
  case ":${PATH:-}:" in
    *:"$install_dir":*) printf 'Run: omniwarrant\n' ;;
    *) printf 'Add this directory to your PATH: %s\nThen run: omniwarrant\n' "$install_dir"
       if [ "$install_dir" = "$HOME/.local/bin" ]; then
         printf '%s\n' 'For this terminal: export PATH="$HOME/.local/bin:$PATH"'
       fi ;;
  esac
  printf '%s\n' 'License notices are in omniwarrant-licenses beside the executable.'
  printf '%s\n' 'If upgrading, stop and restart the existing dashboard to use the new version.'
  docker_note
}
main "$@"
