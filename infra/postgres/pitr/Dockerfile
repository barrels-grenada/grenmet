# PostgreSQL 18 plus WAL-G, for point-in-time recovery (#2195, docs/operations/pitr.md).
# No workflow publishes this image; the owner reviews and publishes it.
# linux/amd64 only, like the core hosts.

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

# WAL-G v3.0.10: its release notes list PostgreSQL 18 in the integration tests. The
# build stops if the download does not match this checksum, which is the one WAL-G
# publishes beside the binary. The Ubuntu 24.04 build needs glibc 2.39; the base has 2.41.
ADD --checksum=sha256:481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377 --chmod=0755 \
  https://github.com/wal-g/wal-g/releases/download/v3.0.10/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g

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
