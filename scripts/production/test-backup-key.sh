#!/usr/bin/env bash
# Does the owner's private key open a real backup? The monthly manual decrypt test
# (docs/operations/restore-drill.md), for a person at a computer:
#   bash scripts/production/test-backup-key.sh [<backup file>]
# Without a file it takes the newest app_prod backup in the Windows Downloads folder.
# It decrypts in memory, so no readable copy of the backup or the key reaches the disk. It
# never prints the key or anything from the backup but the number of tables, and its last
# line is "PASSED: <n> tables" or "FAILED: <why>".
set -uo pipefail
export LC_ALL=C

failed() {
  echo "FAILED: $1"
  exit 1
}

command -v age >/dev/null || failed "age is not on this computer. Run: sudo apt install age"
command -v pg_restore >/dev/null || failed "pg_restore is not on this computer. Run: sudo apt install postgresql-client"

backup=${1:-}
if [[ -z "$backup" ]]; then
  downloads=${BACKUP_DOWNLOADS:-/mnt/c/Users/*/Downloads}
  # By file name, which holds the time of the backup, whoever's folder it is in.
  backup=$(compgen -G "$downloads/app_prod_*.age" | awk -F/ '{print $NF "\t" $0}' | sort | tail -n 1 | cut -f2-)
  [[ -n "$backup" ]] || failed "no app_prod backup in the Downloads folder. Download one first"
fi
[[ -r "$backup" && -s "$backup" ]] || failed "cannot read the backup file, or it is empty. Download it again"
[[ "$(head -c 21 -- "$backup" | tr -d '\0')" == age-encryption.org/v1 ]] ||
  failed "this is not an encrypted backup. Download the file whose name ends in .dump.age"
echo "Backup: ${backup##*/} ($(($(stat -Lc %s -- "$backup") / 1024)) KiB)"

echo "Drag the file with the private key into this window, or paste the key itself."
echo "Nothing shows while you do. Then press Enter."
answer=
# A key file starts with comment lines: when all of it is pasted, the key comes after them.
while IFS= read -rs answer; do
  [[ "$answer" == \#* ]] || break
done
answer=${answer//[$'\r\t']/}
answer=${answer#"${answer%%[! ]*}"}
answer=${answer%"${answer##*[! ]}"}
# Windows puts quotes around a file that is dragged in.
[[ "$answer" == [\"\']*[\"\'] ]] && answer=${answer:1:-1}
[[ -n "$answer" ]] || failed "no key was given. Run this again"

# A USB stick that was plugged in later is not there in WSL, so Windows reads its files.
windows=
case "$answer" in
  [Aa][Gg][Ee]-[Ss][Ee][Cc][Rr][Ee][Tt]-*) kind=pasted ;;
  [A-Za-z]:\\* | \\\\*) kind=windows windows=$answer ;;
  /mnt/[a-z]/*)
    kind=file
    if [[ ! -r "$answer" ]]; then
      windows=${answer#/mnt/}
      kind=windows windows="${windows%%/*}:\\${windows#*/}"
      windows=${windows//\//\\}
    fi
    ;;
  *) kind=file answer=${answer/#\~\//$HOME/} ;;
esac
[[ "$kind" != file || -r "$answer" ]] || failed "there is no key file with that name, and it is not a key either. Run this again"

read_key() {
  case "$kind" in
    pasted) printf '%s\n' "$answer" ;;
    windows) KEY_FILE=$windows WSLENV="${WSLENV:-}:KEY_FILE" powershell.exe -NoProfile -NonInteractive -Command \
      '$f = [IO.File]::OpenRead($env:KEY_FILE); $f.CopyTo([Console]::OpenStandardOutput())' </dev/null 2>/dev/null ;;
    file) cat -- "$answer" ;;
  esac
}

# pg_restore stops reading after the list of contents. The rest is read as well, because age
# checks every part of the file and only sees at the end that nothing is missing. What both
# programs say stays in this variable: an error of age can quote the key.
said=$(
  exec 2>&1
  age -d -i <(read_key) -- "$backup" | {
    pg_restore --list
    listed=$?
    cat >/dev/null
    exit "$listed"
  }
  echo "exits ${PIPESTATUS[*]}"
)
answer=
read -r _ opened listed <<<"${said##*$'\n'}"

if [[ "$opened" != 0 ]]; then
  case "$said" in
    *"no identity matched"*)
      failed "this key does not open this backup. Try the other copy of the key. If that fails too, no encrypted backup can be read: raise it at once" ;;
    *"incorrect passphrase"*)
      failed "the passphrase of the key file is wrong. Run this again" ;;
    *'error: reading "/dev/fd/'*)
      failed "what you gave is not an age private key, or its file could not be read. The key starts with AGE-SECRET-KEY-1" ;;
    *"unexpected EOF"* | *"failed to decrypt and authenticate"* | *"failed to read header"*)
      failed "the backup file is damaged or cut off. Download it again. If the new copy fails too, try the backup from the day before and raise it" ;;
    *) failed "age could not open the backup (exit $opened). Raise it" ;;
  esac
fi
if [[ "$listed" != 0 ]]; then
  case "$said" in
    *"unsupported version"*)
      failed "the key opens the backup, but pg_restore on this computer is too old to list it. Update postgresql-client" ;;
    *) failed "the key opens the backup, but it is not a readable database dump. Try the backup from the day before and raise it" ;;
  esac
fi
tables=$(grep -cE '^[0-9]+; [0-9]+ [0-9]+ TABLE ' <<<"$said")
tables=$((tables - $(grep -cE '^[0-9]+; [0-9]+ [0-9]+ TABLE (DATA|ATTACH) ' <<<"$said")))
((tables > 0)) || failed "the key opens the backup, but it holds no tables. Try the backup from the day before and raise it"

echo "For the practice record in docs/operations/run-it-alone.md:"
echo "| Open a production backup with the private key | $(date +%F) | PASSED: $tables tables, \`${backup##*/}\` |"
echo "PASSED: $tables tables"
