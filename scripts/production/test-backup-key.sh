#!/usr/bin/env bash
# Does the owner's private key open a real backup? The monthly manual decrypt test
# (docs/operations/restore-drill.md), for a person at a computer:
#   bash scripts/production/test-backup-key.sh [<backup file>]
# Without a file it takes the newest app_prod backup in the Windows Downloads folder.
# It decrypts in memory, so no readable copy of the backup or the key reaches the disk. It
# never prints the key or anything from the backup but the number of tables and rows, and its
# last line is "PASSED: <n> tables, <n> rows" or "FAILED: <why>".
# No "set -e": every step that can fail says what to do about it.
set -uo pipefail
export LC_ALL=C

failed() {
  echo "If you ask for help, share only the next line. Never share the key or the backup, also not with an AI agent."
  echo "FAILED: $1"
  exit 1
}
# Without a file name the script takes the newest download, so that one has to go first.
day_before="delete this download, then try the backup from the day before"

command -v age >/dev/null || failed "age is not on this computer. Run: sudo apt install age"
command -v pg_restore >/dev/null || failed "pg_restore is not on this computer. Run: sudo apt install postgresql-client"

# The name of a nightly backup holds its time in UTC. A browser adds " (1)" or "(1)" to a second copy.
form='^app_prod_([0-9]{8})_([0-9]{6})\.dump( ?\([0-9]+\))?\.age$'
backup=${1:-}
unreadable="cannot read the backup file. Give its path in quotes after the command, or save it in the Windows Downloads folder and give no path"
if [[ "$backup" == [A-Za-z]:* || "$backup" == \\\\* ]]; then
  # Dragged in from Windows.
  backup=$(wslpath -u "$backup" 2>/dev/null) || failed "$unreadable"
fi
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
  [[ -n "$backup" ]] || failed "no app_prod backup in the Downloads folder. Download one first, or give its path in quotes after the command"
fi
[[ -f "$backup" && -r "$backup" ]] || failed "$unreadable"
[[ -s "$backup" ]] || failed "the backup file is empty. Download it again"
[[ "$(head -c 21 -- "$backup" | tr -d '\0')" == age-encryption.org/v1 ]] ||
  failed "this is not an encrypted backup. Download the file whose name ends in .dump.age"
[[ "${backup##*/}" =~ $form ]] && made=$(date -ud "${BASH_REMATCH[1]}" +%s 2>/dev/null) ||
  failed "this is not the name of an app_prod backup. Download the file named app_prod_<date>_<time>.dump.age"
name=app_prod_${BASH_REMATCH[1]}_${BASH_REMATCH[2]}.dump.age
days=$((($(date +%s) - made) / 86400))
((days >= 0)) || failed "$name has a date that is still to come. Check the date of this computer"
((days <= 3)) ||
  failed "$name is not from the last days, and an old backup does not show that the key opens the new ones. Download the newest one. If this is the newest, check the date of this computer. If that is right, the backups have stopped: raise it"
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

# Someone may paste the key itself, here or later: when age asks for a passphrase, or while it
# works. So the echo stays off until the script ends, and then every line that is left is read:
# otherwise it would go to the shell, which shows it and keeps it.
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

read_key() {
  if [[ -n "$windows" ]]; then
    KEY_FILE=$windows WSLENV="${WSLENV:-}:KEY_FILE" powershell.exe -NoProfile -NonInteractive -Command \
      '$f = [IO.File]::OpenRead($env:KEY_FILE); $f.CopyTo([Console]::OpenStandardOutput())' </dev/null 2>/dev/null
  else
    cat -- "$file"
  fi
}

# pg_restore writes the whole dump out as SQL, so it has to read every table and every row. awk
# keeps none of it: it looks for the name of the database and counts. The second program reads
# what is left, because age only sees at the end of the file that nothing is missing. What age
# says stays in this variable, because an error can quote the key.
said=$(
  exec 2>&1
  age -d -i <(read_key) -- "$backup" | {
    pg_restore --create -f - | awk '
      rows_follow && $0 == "\\." { rows_follow = 0; next }
      rows_follow { rows++; next }
      /^COPY .* FROM stdin;$/ { rows_follow = 1 }
      /^-- Name: app_prod; Type: DATABASE; / { named = 1 }
      /^-- Name: .*; Type: TABLE; / { tables++ }
      END { print "found", named + 0, tables + 0, rows + 0 }'
    complete=${PIPESTATUS[0]}
    cat >/dev/null
    exit "$complete"
  }
  echo "exits ${PIPESTATUS[*]}"
)
read -r _ opened complete <<<"${said##*$'\n'}"

if [[ "$opened" != 0 ]]; then
  case "$said" in
    *"no identity matched"*)
      failed "this key does not open this backup. Try the other copy of the key, then a new download. If both fail, $day_before. If that fails too, the backups are unreadable: raise it at once" ;;
    *"incorrect passphrase"*)
      failed "the passphrase of the key file is wrong. Run this again" ;;
    *'error: reading "/dev/fd/'* | *"not with a passphrase"*)
      failed "that file is not an age key file, or it could not be read. A key file is plain text and has a line that starts with AGE-SECRET-KEY-1" ;;
    *"unexpected EOF"* | *"failed to decrypt and authenticate"* | *"failed to read header"*)
      failed "the backup file is damaged or cut off. Download it again. If the new copy fails too, $day_before, and raise it" ;;
    *) failed "age could not open the backup (exit $opened). Raise it" ;;
  esac
fi
if [[ "$complete" != 0 ]]; then
  case "$said" in
    *"unsupported version"*)
      failed "the key opens the backup, but pg_restore on this computer is too old to read it. Install a postgresql-client that is as new as the production database" ;;
    *) failed "the key opens the backup, but it is not a complete database dump. It was like that before it was encrypted, so a new download does not help: $day_before, and raise it" ;;
  esac
fi
[[ "$said" =~ found\ ([0-9]+)\ ([0-9]+)\ ([0-9]+) ]] || failed "the contents of the backup could not be counted. Raise it"
named=${BASH_REMATCH[1]} tables=${BASH_REMATCH[2]} rows=${BASH_REMATCH[3]}
((named)) || failed "the key opens the backup, but it is not of the database app_prod, although its name says so. Raise it"
((rows > 0)) || failed "the key opens the backup, but it holds no data: $day_before, and raise it"

echo "The key opens this file, and every table and row in it can be read. No database was built from it."
echo "For the practice record in docs/operations/run-it-alone.md:"
echo "| Open a production backup with the private key | $(date +%F) | PASSED: $tables tables, $rows rows, \`$name\` |"
echo "PASSED: $tables tables, $rows rows"
