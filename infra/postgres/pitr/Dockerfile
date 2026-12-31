# PostgreSQL 18 plus WAL-G, for point-in-time recovery (#2195, docs/operations/pitr.md).
# No workflow publishes this image; the owner reviews and publishes it.
# linux/amd64 only, like the core hosts.

# WAL-G v3.0.10, built here from the source of its release. Its release notes list PostgreSQL 18
# in the integration tests. Its own release file has findings that only a newer Go and a newer
# golang.org/x/net end (docs/operations/pitr.md, "WAL-G from its source").
# This whole stage can go once WAL-G has a full release that is built with Go 1.27.5 and
# golang.org/x/net 0.64.0 or newer, and whose file tells the image scan its version. Then download
# that file, with its checksum, as before.
FROM golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS walg
ADD https://github.com/wal-g/wal-g.git#c4f30d45e0ff829df1ca68033992e48c16051fcc /src
WORKDIR /src/main/pg
# The one change to it: the version that WAL-G's main branch has. It also raises five other
# golang.org/x modules, as far as that version needs.
RUN go get golang.org/x/net@v0.65.0
# One checksum over every file of the source, with that change in go.mod and go.sum. Not over
# files named .git: the builder leaves one in a submodule, with a path of its own machine in it,
# and the build reads none. Go itself compares every module with go.sum. Built as WAL-G's
# Makefile does, without the C libraries for compression and encryption that recovery does not
# use. The image scan reads main.version; with -trimpath it could not.
RUN sum=$(find /src -type f ! -name .git -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum) \
  && { [ "$sum" = "5370b91214ca786dbe3574e5a839a711d2a552ca8628f7578dede37655a463fd  -" ] || { echo "The source is another one: $sum"; exit 1; }; } \
  && go build -o /wal-g -tags "disable_grpc_modules grpcnotrace" -ldflags "-s -w \
    -X github.com/wal-g/wal-g/cmd/pg.gitRevision=c4f30d45e \
    -X github.com/wal-g/wal-g/cmd/pg.walgVersion=v3.0.10 -X main.version=v3.0.10" .

# The same reviewed base as CORE_POSTGRES_IMAGE (PostgreSQL 18.7 on Debian 13), from
# our mirror. Move both together, and the base digest label below with them: a deploy
# compares that label with CORE_POSTGRES_IMAGE (scripts/production/core.sh).
FROM ghcr.io/barrels-grenada/base/postgres:18@sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553

# Debian fixes newer than the base, as in apps/api/fastapi/Dockerfile.prod: bump the date
# to refresh this cached layer. PostgreSQL's own packages are held, so the reviewed
# 18.7 never changes here; it moves only with the base digest.
# ca-certificates: the base ships none. Without them WAL-G cannot verify Cloudflare R2,
# and it retries that error silently, so every push looks like a hang
# (https://github.com/wal-g/wal-g/issues/2550).
ARG DEBIAN_PATCH_DATE=2026-12-21
RUN echo "Debian patch date ${DEBIAN_PATCH_DATE}" \
  && apt-mark hold $(dpkg-query -W -f '${db:Status-Abbrev}${Package}\n' 'postgresql*' 'libpq*' | sed -n 's/^ii //p') \
  && apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=walg --chmod=0755 /wal-g /usr/local/bin/wal-g

# Over the base's gosu, a Go program its start scripts use only to go from root to the
# postgres user. Ours does that with Debian's setpriv, so there is one Go program fewer to
# keep current. Deleted first: the image scan reads layer by layer, and a file that is only
# replaced stays in its result, with every finding of the old program.
RUN rm /usr/local/bin/gosu
COPY --chmod=0755 gosu.sh /usr/local/bin/gosu

# In the image, not mounted from the server: PostgreSQL drops a segment once the archive
# script exits 0, and `sh` exits 0 on a script that is empty or cut short, which a full
# disk or a copy in progress leaves behind. So what the drill tested is what runs, and a
# change to a script needs a new image.
COPY --chmod=0755 pitr-env.sh walg-archive.sh pitr-health.sh pitr-base-backup.sh pitr-fetch.sh /opt/grenmet/pitr/

# The first links the published package to this repository.
LABEL org.opencontainers.image.source=https://github.com/barrels-grenada/grenmet \
  org.opencontainers.image.base.digest=sha256:b9f6b8ff03b62f3cfd9d9ba3fe56226a9991c79d3fb46fd46536263bf02be553

# Stop the build, not the database, if the binary cannot run on this base. Text indexes
# depend on the C library's sort order, so a base with another version must not slip in.
# The start scripts must still call gosu the one way ours understands, and pitr-fetch.sh
# needs Perl's JSON reader, which comes with the base.
RUN wal-g --version | grep -F 'v3.0.10' \
  && postgres --version | grep -F ' 18.7 ' \
  && getconf GNU_LIBC_VERSION | grep -Fx 'glibc 2.41' \
  && test -s /etc/ssl/certs/ca-certificates.crt \
  && perl -MJSON::PP -e 1 \
  && test "$(grep -h gosu /usr/local/bin/docker-*.sh | sed 's/^[[:space:]]*//' | sort -u)" = 'exec gosu postgres "$BASH_SOURCE" "$@"' \
  && test "$(gosu postgres sh -c 'echo "$(id -un):$(id -gn) $HOME"')" = 'postgres:postgres /var/lib/postgresql' \
  && gosu postgres grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
