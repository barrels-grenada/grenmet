#!/bin/sh
# Fetches a base backup for a restore (#2195, docs/operations/pitr.md, "Restore to a
# timestamp"). Run it in the restore container instead of `wal-g backup-fetch`:
#   sh /opt/grenmet/pitr/pitr-fetch.sh <data directory> <base backup> <its time on the server's list>
# The time is `unknown` when that list is lost.
#
# It checks the backup's folder before the download and once more after it:
#   - the folder holds the files that the backup recorded, all of them and no other;
#   - the data files have the total size that the backup recorded;
#   - nothing is newer than the backup's finish marker, or that marker than the server's list.
# The data directory gets its name only after the second check, so a restore that stopped
# leaves nothing that PostgreSQL would start from.
set -eu
umask 077
stop() {
  echo "$1" >&2
  exit 1
}
[ $# = 3 ] || {
  echo "usage: pitr-fetch.sh <data directory> <base backup> <its time on the server's list, or unknown>" >&2
  exit 2
}
dir=$1 name=$2 listed=$3
new="$dir.unchecked"
work=$(mktemp -d)
ended() {
  status=$?
  rm -rf "$work"
  [ "$status" = 0 ] || echo "STOPPED, nothing was restored to $dir: see \"When the folder check stops\" in docs/operations/pitr.md" >&2
}
trap ended EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

printf '%s\n' "$name" | grep -Eqx 'base_[0-9A-F]{24}' || stop "not the name of a base backup"
for used in "$dir" "$new"; do
  [ ! -e "$used" ] || stop "$used is already there: restore into a new volume"
done
latest=
if [ "$listed" != unknown ]; then
  printf '%s\n' "$listed" | grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z' && latest=$(date -d "$listed" +%s) ||
    stop "not a time as the server's list writes it"
  # 60 seconds allow for a difference between the server's clock and the store's.
  latest=$(date -u -d "@$((latest + 60))" '+%Y-%m-%d %H:%M:%S')
fi

ask() { TZ=UTC timeout -k 10 120 wal-g st "$@"; }
check() {
  ask ls basebackups_005/ >"$work/markers"
  ask ls -r "basebackups_005/$name/" >"$work/folder"
  ask cat "basebackups_005/${name}_backup_stop_sentinel.json" >"$work/marker.json"
  ask cat "basebackups_005/$name/files_metadata.json" >"$work/record.json"
  perl -MJSON::PP -e '
    use strict;
    use warnings;
    my ($work, $name, $latest) = @ARGV;
    my @wrong;
    sub text { open(my $file, "<", "$work/$_[0]") or die "$_[0]: $!\n"; local $/; return <$file> // "" }
    sub json { my $value = eval { decode_json(text($_[0])) }; ref $value eq "HASH" or die "cannot read $_[0]\n"; return $value }
    # A line of a listing: "obj <size> <date> <time> +0000 UTC <name>". Times in this form
    # sort as text.
    my $entry = qr/^obj +(\d+) +(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?) \+0000 UTC +([\w.\/-]+) *$/a;
    sub lines {
      my ($head, @lines) = split /\n/, text($_[0]);
      ($head // "") =~ /^type +size +last modified +name *$/ or die "the store gave no listing\n";
      return @lines;
    }

    my @finished = map { /$entry/ && $3 eq "${name}_backup_stop_sentinel.json" ? $2 : () } lines("markers");
    @finished == 1 or die "the store lists " . @finished . " finish markers of this backup\n";
    my $finished = $finished[0];
    push @wrong, "the finish marker is from $finished, later than the server\x27s list says"
      if $latest ne "" && $finished gt $latest;

    my (%size, %time);
    for (lines("folder")) {
      if (!/$entry/) { push @wrong, "an entry that no base backup has"; next }
      push @wrong, "$3 is there twice" if exists $size{$3};
      ($size{$3}, $time{$3}) = ($1, $2);
    }

    my $marker = json("marker.json");
    die "this backup builds on another one, which this script does not check\n" if grep { /^Delta/ } keys %$marker;
    my $parts = json("record.json")->{TarFileSets};
    my @parts = ref $parts eq "HASH" ? keys %$parts : ();
    # WAL-G records every data file but pg_control, which ends like the label file.
    my ($label) = grep { /^backup_label\.tar/ } @parts or die "the backup recorded no data files\n";
    push @parts, $label =~ s/^backup_label/pg_control/r;
    my @data = map { "tar_partitions/$_" } @parts;
    my %recorded = map { $_ => 1 } @data, "metadata.json", "files_metadata.json";

    push @wrong, "$_ is not in the backup\x27s record" for grep { !$recorded{$_} } sort keys %size;
    push @wrong, "a recorded file is missing" for grep { !exists $size{$_} } keys %recorded;
    push @wrong, "$_ is newer than the finish marker" for grep { $time{$_} gt $finished } sort keys %time;
    my $total = 0;
    $total += $size{$_} // 0 for @data;
    my $expected = $marker->{CompressedSize} // "no size";
    push @wrong, "the data files hold $total bytes, the backup recorded $expected" if $total ne $expected;

    if (@wrong) { print STDERR "$name: $_\n" for @wrong; exit 1 }
    print "$name: ", scalar(@data), " data files, $total bytes, finished $finished: as the backup left them\n";
  ' "$work" "$name" "$latest"
}

check
[ -n "$latest" ] || echo "$name: not compared with the server's list"
mkdir -m 700 "$new"
wal-g backup-fetch "$new" "$name"
check
mv "$new" "$dir"
