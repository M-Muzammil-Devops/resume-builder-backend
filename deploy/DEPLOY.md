# Deploying CVotter (resume-builder)

Production and staging are deployed ONLY with the repo's stack tooling, see **deploy/stack/README.md**:

- `deploy/stack/setup-server.sh`  set up a new server, or adopt a running one (opt-in steps, `--dry-run`)
- `deploy/stack/adopt.sh`         move the running containers into the stack layout, one at a time, with health gates
- `be-deploy.sh` / `fe-deploy.sh` build and roll the services (zero downtime, db/redis are never touched)

The old single-host `deploy/deploy.sh` and its wrapper `deploy/update.sh` (systemd backend, one frontend, `down --remove-orphans` on the compose project that
also owns postgres/redis) were removed on 2026-12-14 because running it against a live server could recreate the database.
`deploy/docker-compose.prod.yml`, `deploy/nginx/` and `deploy/host/` stay until the legacy layout is retired
(the pre-adoption rb-slim compose, deploy/stack/legacy/, was removed after the 2026-12-14 cutover; see git history).
