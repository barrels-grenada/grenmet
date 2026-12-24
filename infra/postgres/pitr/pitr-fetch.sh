#!/bin/sh
# Fetches a base backup for a restore (#2195, docs/operations/pitr.md, "Restore to a
# timestamp"). Run it in the restore container instead of `wal-g backup-fetch`:
#   sh /opt/grenmet/pitr/pitr-fetch.sh <data directory> <base backup> <its time on the server's list> <target time>
# It needs that time, because the bucket cannot say whether a base backup ever passed its checks.
#
# It checks the backup's folder before the download and once more after it:
#   - the folder holds the files that the backup recorded, all of them and no other;
#   - the data files have the total size that the backup recorded;
#   - nothing is newer than the backup's finish marker, and that marker has the time that the
#     server's list says;
#   - the backup recorded no damaged page, which a restore would bring back.
# Then it writes the settings of the restore, and stops when the backup brought other settings
# that run commands. The data directory gets its name only after all of this, so a restore that
# stopped leaves nothing that PostgreSQL would start from.
#
# With --check in place of the data directory, and without a target time, it only checks.
# pitr-base-backup.sh does that before it calls a base backup good, so one that a restore would
# refuse shows the same day, and in every run for the oldest one that a restore needs.
set -eu
umask 077
stop() {
  echo "$1" >&2
  exit 1
}
case "${1:-}/$#" in
  --check/3 | [!-]*/4) ;;
  *)
    echo "usage: pitr-fetch.sh <data directory> <base backup> <its time on the server's list> <target time>, or pitr-fetch.sh --check <base backup> <its time>" >&2
    exit 2
    ;;
esac
dir=$1 name=$2 listed=$3 target=${4:-}
new="$dir.unchecked"
work=$(mktemp -d)
ended() {
  status=$?
  rm -rf "$work"
  # The check ends with 3 when the folder differs, with 4 when the backup was made with
  # damaged pages, and with anything else when it could not tell.
  case "$dir/$status" in
    */0 | --check/*) ;;
    */3) echo "STOPPED: the folder of $name is not as the backup left it. Start nothing from this volume, delete it, and see \"When the folder check stops\" in docs/operations/pitr.md" ;;
    */4) echo "STOPPED: $name was made with damaged pages. Start nothing from this volume, delete it, and see \"When the folder check stops\" in docs/operations/pitr.md" ;;
    *) echo "STOPPED by the error above. Start nothing from this volume, delete it, correct the error and run this again" ;;
  esac >&2
}
trap ended EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

printf '%s\n' "$name" | grep -Eqx 'base_[0-9A-F]{24}' || stop "not the name of a base backup"
# The backup's own record grows with the number of files in the database. This is room for
# about 100,000 of them, which take 85 MB of memory to read.
most="${MAX_RECORD_BYTES:-16777216}"
# For each of the four questions of a check, and for each time that it reads the answers. The
# weekly base backup has to end before a deploy gives up on the lock, so there it is less.
limit=120
if [ "$dir" = --check ]; then
  limit=20
else
  for used in "$dir" "$new"; do
    [ ! -e "$used" ] || stop "$used is already there: restore into a new volume"
  done
  printf '%s\n' "$target" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?[+]00' ||
    stop "\"$target\" is not a target time in UTC, such as 2026-12-21 01:15:00+00"
fi
printf '%s\n' "$listed" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z' && at=$(date -d "$listed" +%s) ||
  stop "$name: \"$listed\" is not a time as the server's list writes it for a good one"
# The list has the time just after the marker, by the server's clock. This allows for a
# difference between that clock and the store's.
latest=$(date -u -d "@$((at + 60))" '+%Y-%m-%d %H:%M:%S')
earliest=$(date -u -d "@$((at - 600))" '+%Y-%m-%d %H:%M:%S')

ask() { # ask <question to the store>
  TZ=UTC timeout -k 5 "$limit" wal-g st "$@" && return
  status=$?
  # WAL-G says nothing when it is stopped.
  case $status in 124 | 137) why="nothing came in $limit seconds" ;; *) why="exit $status" ;; esac
  echo "$name: the store did not answer \"wal-g st $*\": $why" >&2
  return 1
}
# Asks for the listings first. The record is read only when it is from this backup by its time,
# and not too large.
check() {
  rm -f "$work/marker.json" "$work/record.json"
  ask ls basebackups_005/ >"$work/markers" &&
    ask ls -r "basebackups_005/$name/" >"$work/folder" &&
    compare &&
    ask cat "basebackups_005/${name}_backup_stop_sentinel.json" >"$work/marker.json" &&
    ask cat "basebackups_005/$name/files_metadata.json" >"$work/record.json" &&
    compare
}
# The download is complete here. A question without an answer must not throw it away, so it is
# asked again, five times in all. A folder that differs stops at once.
check_again() {
  for pause in 5 30 60 120; do
    status=0
    check || status=$?
    case $status in 0 | 3 | 4) return "$status" ;; esac
    echo "$name: asks again in $pause seconds" >&2
    sleep "$pause"
  done
  check
}
# compare: what the listings say, and once they are there, the backup's marker and record.
compare() {
  status=0
  timeout -k 5 "$limit" perl -MJSON::PP -e '
    use strict;
    use warnings;
    my ($work, $name, $earliest, $latest, $most) = @ARGV;
    my @wrong;
    sub differs { print STDERR "$name: $_\n" for @wrong, @_; exit 3 }
    sub unclear { differs(@_) if @wrong; print STDERR "$name: $_[0]\n"; exit 1 }
    sub text { open(my $file, "<", "$work/$_[0]") or unclear("$_[0]: $!"); local $/; return <$file> // "" }
    sub json { my $value = eval { decode_json(text($_[0])) }; ref $value eq "HASH" or differs("cannot read $_[0]"); return $value }
    # A line of a listing: "obj <size> <date> <time> +0000 UTC <name>". Times in this form
    # sort as text.
    my $entry = qr/^obj +(\d+) +(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?) \+0000 UTC +([\w.\/-]+) *$/a;
    sub lines {
      my $bytes = -s "$work/$_[0]" // 0;
      unclear("the store\x27s listing has $bytes bytes, more than the $most that this check reads (MAX_RECORD_BYTES)") if $bytes > $most;
      my ($head, @lines) = split /\n/, text($_[0]);
      ($head // "") =~ /^type +size +last modified +name *$/ or unclear("the store gave no listing of its $_[0]");
      return @lines;
    }

    my @finished = map { /$entry/ && $3 eq "${name}_backup_stop_sentinel.json" ? [$1, $2] : () } lines("markers");
    @finished == 1 or differs("the store lists " . @finished . " finish markers");
    my ($marked, $finished) = @{$finished[0]};
    push @wrong, "the finish marker is from $finished, later than the server\x27s list says"
      if $finished gt $latest;
    push @wrong, "the finish marker is from $finished, long before the server\x27s list says"
      if $finished lt $earliest;

    my (%size, %time);
    for (lines("folder")) {
      if (!/$entry/) {
        # Its name is not repeated here. The time is enough to find it.
        push @wrong, /^obj +\d+ +(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/a
          ? "a file with an unusual name, stored at $1 UTC, is not in the backup\x27s record"
          : "a line of the listing cannot be read";
        next;
      }
      push @wrong, "$3 is there twice" if exists $size{$3};
      ($size{$3}, $time{$3}) = ($1, $2);
    }

    my @newer = grep { $time{$_} gt $finished } sort keys %time;
    my $list = "files_metadata.json";
    exists $size{$list} or differs("$list is missing");
    # Whoever wrote it, it is not the record of this backup: the rest cannot be compared.
    differs(map { "$_ is newer than the finish marker" } @newer) if $time{$list} gt $finished;
    for (["the finish marker", $marked, "marker.json"], [$list, $size{$list}, "record.json"]) {
      my ($what, $bytes, $file) = @$_;
      unclear("$what has $bytes bytes, more than the $most that this check reads (MAX_RECORD_BYTES)") if $bytes > $most;
      unclear("$what is not the $bytes bytes that the store lists") if -e "$work/$file" && (-s _ || 0) != $bytes;
    }
    exit 0 if !-e "$work/record.json";

    my $marker = json("marker.json");
    differs("it builds on another one, which this script does not check") if grep { /^Delta/i } keys %$marker;
    my $expected = $marker->{CompressedSize} // "";
    $expected =~ /\A\d+\z/a or differs("the backup recorded no size");
    my $record = json("record.json");
    my $parts = $record->{TarFileSets};
    my @parts = ref $parts eq "HASH" ? keys %$parts : ();
    # WAL-G records every data file but pg_control, which ends like the label file.
    my ($label) = grep { /^backup_label\.tar/ } @parts or differs("the backup recorded no data files");
    my $control = $label =~ s/^backup_label/pg_control/r;
    push @parts, $control;
    my @data = map { "tar_partitions/$_" } @parts;
    my %recorded = map { $_ => 1 } @data, "metadata.json", "files_metadata.json";

    push @wrong, "$_ is not in the backup\x27s record" for grep { !$recorded{$_} } sort keys %size;
    push @wrong, "a recorded file is missing" for grep { !exists $size{$_} } keys %recorded;
    push @wrong, "$_ is newer than the finish marker" for grep { $recorded{$_} } @newer;
    my $total = 0;
    $total += $size{$_} // 0 for @data;
    # WAL-G reads its total before the uploads of these two small files have ended, so it may
    # not have counted one of them, or both. It waits for all others.
    my ($one, $other) = map { $size{"tar_partitions/$_"} // 0 } $label, $control;
    push @wrong, "the data files hold $total bytes, the backup recorded $expected"
      if !grep { $expected == $total - $_ } 0, $one, $other, $one + $other;

    my $files = $record->{Files};
    ref $files eq "HASH" && %$files or push @wrong, "the backup recorded no list of files";
    differs() if @wrong;
    if (my $damaged = grep { ref $_ eq "HASH" && $_->{CorruptBlocks} } values %$files) {
      print STDERR "$name: $damaged of its files held damaged pages when it was made\n";
      exit 4;
    }
    print "$name: ", scalar(@data), " data files, $total bytes, finished $finished UTC: as the backup left them\n";
  ' "$work" "$name" "$earliest" "$latest" "$most" || status=$?
  case $status in 124 | 137) echo "$name: the answers were not compared within $limit seconds" >&2 ;; esac
  return "$status"
}

check
[ "$dir" != --check ] || exit 0
# PostgreSQL has to reach it through its parent.
(umask 022 && mkdir -p "${dir%/*}")
mkdir -m 700 "$new"
wal-g backup-fetch "$new" "$name"
check_again
# PostgreSQL takes the last of two, so what is left of an earlier restore does no harm.
own="restore_command = 'wal-g wal-fetch %f %p'"
touch "$new/recovery.signal"
cat >>"$new/postgresql.auto.conf" <<EOF
$own
recovery_target_time = '$target'
recovery_target_timeline = current
recovery_target_action = promote
EOF
# A backup can carry settings that run commands. Only the one above may be there. The files are
# read as plain bytes, whatever else they hold.
commands=$(cd "$new" && LC_ALL=C grep -ahiE '^[[:space:]]*(include|data_directory|jit_provider|[a-z_.]*(command|librar))' postgresql.conf postgresql.auto.conf) ||
  stop "the settings of the restored database could not be read"
[ "$(printf '%s\n' "$commands" | sort -u)" = "$own" ] ||
  stop "the restored settings can run other commands than this restore's. Show the owner what is there:
$commands"
mv "$new" "$dir"
