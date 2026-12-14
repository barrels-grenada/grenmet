# Sourced by core.sh and postgres-major-upgrade.sh (the callers set the shell options).
# Copies the db init and grant scripts from the checkout to the fixed deploy path the db
# container bind-mounts, so no other CI job touching the runner workspace can remove them
# (#3917). Callers run in infra/docker and hold the core flock.
sync_db_scripts() {
  local script dest
  CORE_DB_SCRIPTS_DIR=${CORE_DB_SCRIPTS_DIR:-/opt/grenmet/infra/postgres}
  export CORE_DB_SCRIPTS_DIR
  mkdir -p "$CORE_DB_SCRIPTS_DIR"
  for script in init-databases.sh grant-api-runtime.sh grant-wxproducts-runtime.sh; do
    [[ -f "../postgres/$script" && -s "../postgres/$script" ]] || {
      echo "infra/postgres/$script is missing from the checkout; refusing to continue." >&2
      return 1
    }
    dest="$CORE_DB_SCRIPTS_DIR/$script"
    # A failed earlier mount can leave an empty directory here.
    if [[ -d "$dest" ]]; then rmdir "$dest" || { echo "$dest is a non-empty directory" >&2; return 1; }; fi
    # Write in place, not rename: a bind-mounted file is pinned by inode, so only an
    # in-place write reaches the running db container.
    cat "../postgres/$script" > "$dest"
    chmod 0644 "$dest"
  done
}
