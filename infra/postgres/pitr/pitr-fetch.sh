#!/bin/sh
# Fetches a base backup for a restore (#2195, docs/operations/pitr.md, "Restore to a
# timestamp"). Run it in the restore container instead of `wal-g backup-fetch`:
#   sh /opt/grenmet/pitr/pitr-fetch.sh <data directory> <base backup> <its time on the server's list>
# The time is `unknown` when that list and its copy are lost.
#
# It checks the backup's folder before the download and once more after it:
#   - the folder holds the files that the backup recorded, all of them and no other;
#   - the data files have the total size that the backup recorded;
#   - nothing is newer than the backup's finish marker, or that marker than the server's list;
#   - the backup recorded no damaged page, which a restore would bring back.
# The data directory gets its name only after the second check, so a restore that stopped
# leaves nothing that PostgreSQL would start from.
#
# With --check in place of the data directory it only checks. pitr-base-backup.sh does that
# before it calls a base backup good, so one that a restore would refuse shows the same day,
# and again before it removes the ones older than the last one that a restore needs.
set -eu
umask 077
stop() {
  echo "$1" >&2
  exit 1
}
[ $# = 3 ] || {
  echo "usage: pitr-fetch.sh <data directory | --check> <base backup> <its time on the server's list, or unknown>" >&2
  exit 2
}
dir=$1 name=$2 listed=$3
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
# Four questions per check. The weekly base backup has to end before a deploy gives up on
# the lock, so there each one gets less time.
limit=120
if [ "$dir" = --check ]; then
  limit=20
else
  for used in "$dir" "$new"; do
    [ ! -e "$used" ] || stop "$used is already there: restore into a new volume"
  done
fi
latest=
if [ "$listed" != unknown ]; then
  printf '%s\n' "$listed" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z' && latest=$(date -d "$listed" +%s) ||
    stop "not a time as the server's list writes it"
  # 60 seconds allow for a difference between the server's clock and the store's.
  latest=$(date -u -d "@$((latest + 60))" '+%Y-%m-%d %H:%M:%S')
fi

ask() { TZ=UTC timeout -k 5 "$limit" wal-g st "$@"; }
check() {
  ask ls basebackups_005/ >"$work/markers"
  ask ls -r "basebackups_005/$name/" >"$work/folder"
  ask cat "basebackups_005/${name}_backup_stop_sentinel.json" >"$work/marker.json"
  ask cat "basebackups_005/$name/files_metadata.json" >"$work/record.json"
  perl -MJSON::PP -e '
    use strict;
    use warnings;
    my ($work, $name, $latest) = @ARGV;
    sub unclear { print STDERR "$name: $_[0]\n"; exit 1 }
    sub differs { print STDERR "$name: $_\n" for @_; exit 3 }
    sub text { open(my $file, "<", "$work/$_[0]") or unclear("$_[0]: $!"); local $/; return <$file> // "" }
    sub json { my $value = eval { decode_json(text($_[0])) }; ref $value eq "HASH" or differs("cannot read $_[0]"); return $value }
    # A line of a listing: "obj <size> <date> <time> +0000 UTC <name>". Times in this form
    # sort as text.
    my $entry = qr/^obj +(\d+) +(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?) \+0000 UTC +([\w.\/-]+) *$/a;
    sub lines {
      my ($head, @lines) = split /\n/, text($_[0]);
      ($head // "") =~ /^type +size +last modified +name *$/ or unclear("the store gave no listing");
      return @lines;
    }

    my @finished = map { /$entry/ && $3 eq "${name}_backup_stop_sentinel.json" ? $2 : () } lines("markers");
    @finished == 1 or differs("the store lists " . @finished . " finish markers");
    my $finished = $finished[0];
    my @wrong;
    push @wrong, "the finish marker is from $finished, later than the server\x27s list says"
      if $latest ne "" && $finished gt $latest;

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
    push @wrong, "$_ is newer than the finish marker" for grep { $recorded{$_} && $time{$_} gt $finished } sort keys %time;
    my $total = 0;
    $total += $size{$_} // 0 for @data;
    # WAL-G reads its total before the uploads of these two small files have ended, so it may
    # not have counted them. It waits for all others.
    my $counted = $total;
    $counted -= $size{"tar_partitions/$_"} // 0 for $label, $control;
    push @wrong, "the data files hold $total bytes, the backup recorded $expected" if $expected < $counted || $expected > $total;

    my $files = $record->{Files};
    ref $files eq "HASH" or push @wrong, "the backup recorded no list of files";
    differs(@wrong) if @wrong;
    if (my $damaged = grep { ref $_ eq "HASH" && $_->{CorruptBlocks} } values %$files) {
      print STDERR "$name: $damaged of its files held damaged pages when it was made\n";
      exit 4;
    }
    print "$name: ", scalar(@data), " data files, $total bytes, finished $finished UTC: ",
      $latest ne "" ? "as the backup left them\n" : "they match the backup\x27s own record. NOT compared with the server\x27s list\n";
  ' "$work" "$name" "$latest"
}

check
[ "$dir" != --check ] || exit 0
mkdir -m 700 "$new"
wal-g backup-fetch "$new" "$name"
check
mv "$new" "$dir"
