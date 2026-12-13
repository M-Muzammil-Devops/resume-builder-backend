# deploy/stack - CVotter server stack (compose + nginx + templates)

Everything a fresh Ubuntu server needs besides your own `.env`:

| File | What |
|---|---|
| `setup-server.sh` | one-shot, idempotent setup (Docker, nginx, certbot, data dirs, build, migrate, start, health checks) |
| `docker-compose.yml` | the slim stack: postgres, redis, api A/B, renderer, office, frontend A/B, frontend-print; backend images build from the repo `Dockerfile` |
| `docker-compose.print-netns.yml` | documented fallback for the print view (netns mode) |
| `.env.example` | app settings template (secrets empty: fill them in your own `.env`, never commit it) |
| `services.env.example` | RENDERER_SECRET / OFFICE_SECRET template (setup-server.sh generates them) |
| `nginx/` | site template (TLS + bootstrap), Cloudflare real-IP, brotli, header snippet |

Fresh server:

    git clone -b staging https://github.com/M-Muzammil-Devops/resume-builder-backend.git ~/resume-builder-backend
    ~/resume-builder-backend/deploy/stack/setup-server.sh --env-file ~/cvotter.env --domain cvotter.com --email you@example.com

The script clones the frontend, copies these files to `~/cvotter-stack` (existing files are never overwritten), builds the
images from the Dockerfiles inside the repos and installs itself as `~/setup-server.sh`. Updates afterwards:
`~/resume-builder-backend/be-deploy.sh` and `~/resume-builder-frontend/fe-deploy.sh`.

Never committed here: `.env`, `services.env`, certificates, keys, cloudflared config.
