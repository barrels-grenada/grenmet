#!/usr/bin/env bash
# For the owner, on the computer where the offline key is connected: decrypts one backup
# set and sends it straight to the server (docs/operations/restore-live.md, step 2).
#
#   bash scripts/production/restore-live-send.sh <folder with the seven .age files> <key file> <ssh target>
#
# No decrypted file is written on this computer, and the key is only read here, by age.
# On the server the dumps arrive in ~/live-restore-in, which only that login can open.
set -euo pipefail
databases="app_prod wxwatch wxproducts eregister janitorial transport gms_cms"

failed() {
  echo "FAILED: $1" >&2
  exit 1
}
(($# == 3)) || failed "give three things: the folder with the seven .age files, the key file, and the server as in your ssh command"
folder=$1 key=$2 server=$3
command -v age >/dev/null || failed "age is not on this computer. Run: sudo apt install age"
[[ -d "$folder" ]] || failed "$folder is not a folder"
[[ -f "$key" && -r "$key" ]] || failed "the key file cannot be read. Is the medium connected? In Ubuntu on Windows, for drive E: sudo mkdir -p /mnt/e && sudo mount -t drvfs -o ro E: /mnt/e"
[[ "$server" != -* ]] || failed "the server cannot start with a dash"

# Exactly one file for each database, all of the same run.
files=() stamps=""
for database in $databases; do
  found=()
  for file in "$folder/$database"_[0-9]*.dump.age; do [[ ! -s "$file" ]] || found+=("$file"); done
  ((${#found[@]} == 1)) || failed "the folder holds ${#found[@]} files named ${database}_<date>_<time>.dump.age, and exactly one is needed"
  files+=("${found[0]}")
  [[ "${found[0]##*/"$database"_}" =~ ^([0-9]{8})_([0-9]{2})[0-9]{4}\.dump\.age$ ]] || failed "${found[0]##*/} is not the name of a nightly backup"
  stamps+="${BASH_REMATCH[1]} ${BASH_REMATCH[2]}"$'\n'
done
echo "Backup set (UTC):"
sort <<<"${stamps%$'\n'}" | uniq -c | awk '{print "  " $1 " files from " $2 ", hour " $3}'

ssh "$server" 'umask 077 && mkdir -p live-restore-in && chmod 700 live-restore-in && rm -f live-restore-in/*.dump live-restore-in/*.partial' ||
  failed "the server cannot be reached. Nothing was sent"
i=0
for database in $databases; do
  # ".partial" until age has seen the end of the file, so a cut-off dump never looks complete.
  age -d -i "$key" -- "${files[i]}" | ssh "$server" "umask 077 && cat > live-restore-in/$database.partial" ||
    failed "$database did not arrive. Take the medium out when you stop here; run the same line to try again"
  ssh "$server" "mv live-restore-in/$database.partial live-restore-in/$database.dump" </dev/null || failed "$database did not arrive. Run the same line again"
  echo "sent $database"
  i=$((i + 1))
done
echo "SENT: seven dumps. Take the medium with the key out now."
