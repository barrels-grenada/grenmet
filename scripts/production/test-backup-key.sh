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

# The name of a nightly backup holds its time in UTC. A browser adds " (1)" to a second copy.
form='^app_prod_([0-9]{8})_([0-9]{6})\.dump( \([0-9]+\))?\.age$'
backup=${1:-}
if [[ -z "$backup" ]]; then
  # The newest backup by its name, whoever's folder it is in, and of that one the last download.
  newest=
  while IFS= read -r file; do
    [[ "${file##*/}" =~ $form ]] || continue
    stamp=${BASH_REMATCH[1]}${BASH_REMATCH[2]}
    if [[ "$stamp" > "$newest" || ("$stamp" == "$newest" && "$file" -nt "$backup") ]]; then
      newest=$stamp backup=$file
    fi
  done < <(compgen -G "${BACKUP_DOWNLOADS:-/mnt/c/Users/*/Downloads}/app_prod_*.age")
  [[ -n "$backup" ]] || failed "no app_prod backup in the Downloads folder. Download one first"
fi
[[ -r "$backup" && -s "$backup" ]] || failed "cannot read the backup file, or it is empty. Download it again"
[[ "$(head -c 21 -- "$backup" | tr -d '\0')" == age-encryption.org/v1 ]] ||
  failed "this is not an encrypted backup. Download the file whose name ends in .dump.age"
[[ "${backup##*/}" =~ $form ]] && made=$(date -ud "${BASH_REMATCH[1]}" +%s 2>/dev/null) ||
  failed "this is not the name of an app_prod backup. Download the file named app_prod_<date>_<time>.dump.age"
name=app_prod_${BASH_REMATCH[1]}_${BASH_REMATCH[2]}.dump.age
days=$((($(date +%s) - made) / 86400))
((days >= 0 && days <= 3)) ||
  failed "$name is not from the last days, and an old backup does not show that the key opens the new ones. Download the newest one. If this is the newest, the backups have stopped: raise it"
echo "Backup: $name ($(($(stat -Lc %s -- "$backup") / 1024)) KiB)"

# Takes a line when it names the key file. A USB stick that was plugged in later is not there in
# WSL, so Windows reads its files.
file= windows=
take() {
  local line=${1//[$'\r\t']/}
  line=${line#"${line%%[! ]*}"}
  line=${line%"${line##*[! ]}"}
  # Windows puts quotes around a file that is dragged in.
  [[ "$line" == [\"\']*[\"\'] ]] && line=${line:1:-1}
  line=${line/#\~\//$HOME/}
  if [[ -f "$line" && -r "$line" ]]; then
    file=$line
  elif [[ "$line" == [A-Za-z]:\\* || "$line" == \\\\* ]]; then
    windows=$line
  elif [[ "$line" == /mnt/[a-z]/* ]]; then
    line=${line#/mnt/}
    windows="${line%%/*}:\\${line#*/}"
    windows=${windows//\//\\}
  else
    return 1
  fi
}
next_line() { IFS= read -r "$@" line || [[ -n "$line" ]]; }

# Someone may paste the key itself here. So every line is read, with the echo off from the first
# to the last: one that is left over would go to the shell, which shows it and keeps it.
echoing=
if [[ -t 0 ]]; then
  echoing=$(stty -g)
  swallow_rest() {
    local rest
    trap '' INT TERM HUP TSTP
    while IFS= read -r -N 4096 -t 0.5 rest || [[ -n "$rest" ]]; do :; done
    stty "$echoing"
  }
  trap swallow_rest EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  # Ctrl+Z would give the rest of a paste to the shell.
  trap '' TSTP
  stty -echo
fi
echo "Drag the file with the private key into this window, then press Enter."
echo "Nothing shows while you do."
next_line || failed "no key file was given. Run this again"
until take "$line"; do
  next_line -t 1 && continue
  echo "That is not a key file. Drag in the file itself, not the text of the key, or press Ctrl+C to stop."
  next_line || failed "no key file was given. Run this again"
done
line=
if [[ -n "$echoing" ]]; then
  swallow_rest
  trap - EXIT INT TERM HUP TSTP
fi

read_key() {
  if [[ -n "$windows" ]]; then
    KEY_FILE=$windows WSLENV="${WSLENV:-}:KEY_FILE" powershell.exe -NoProfile -NonInteractive -Command \
      '$f = [IO.File]::OpenRead($env:KEY_FILE); $f.CopyTo([Console]::OpenStandardOutput())' </dev/null 2>/dev/null
  else
    cat -- "$file"
  fi
}

# pg_restore stops reading after the list of contents. The rest is read as well, because age
# checks every part of the file and only sees at the end that nothing is missing. What both
# programs say stays in this variable: an error of age can quote the key. It goes on through
# pipes only, because bash writes a long here-string to a temporary file.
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
read -r _ opened listed <<<"${said##*$'\n'}"

if [[ "$opened" != 0 ]]; then
  case "$said" in
    *"no identity matched"*)
      failed "this key does not open this backup. Try the other copy of the key, then a new download, then the backup from the day before. If all fail, the backups are unreadable: raise it at once" ;;
    *"incorrect passphrase"*)
      failed "the passphrase of the key file is wrong. Run this again" ;;
    *'error: reading "/dev/fd/'*)
      failed "that file is not an age key file, or it could not be read. A key file is plain text and has a line that starts with AGE-SECRET-KEY-1" ;;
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
entries() { printf '%s\n' "$said" | grep -cE "^[0-9]+; [0-9]+ [0-9]+ $1 "; }
tables=$(($(entries TABLE) - $(entries 'TABLE (DATA|ATTACH)')))
((tables > 0)) || failed "the key opens the backup, but it holds no tables. Try the backup from the day before and raise it"

echo "For the practice record in docs/operations/run-it-alone.md:"
echo "| Open a production backup with the private key | $(date +%F) | PASSED: $tables tables, \`$name\` |"
echo "PASSED: $tables tables"
