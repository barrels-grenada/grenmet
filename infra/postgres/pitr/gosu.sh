#!/bin/sh
# gosu <user> <command> [arguments]: run the command as that user, not as root (#2195).
# Installed as /usr/local/bin/gosu, over the program of that name in the PostgreSQL image,
# whose start scripts use it one way: `gosu postgres <itself>`. This one calls setpriv, which
# comes from Debian and so gets Debian's fixes. Like gosu it replaces itself with the
# command, sets the user's groups and sets HOME. It takes a user name only, no `:group`.
set -eu
[ "$#" -ge 2 ] || { echo "usage: gosu <user> <command> [arguments]" >&2; exit 64; }
user=$1
shift
HOME=$(getent passwd "$user" | cut -d: -f6)
[ -n "$HOME" ] || { echo "gosu: no such user: $user" >&2; exit 1; }
export HOME
group=$(id -g "$user")
exec setpriv --reuid "$user" --regid "$group" --init-groups -- "$@"
