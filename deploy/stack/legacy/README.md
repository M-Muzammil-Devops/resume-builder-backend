# deploy/stack/legacy - rollback path until adoption ONLY (delete this folder afterwards)

docker-compose.rb-slim.yml is the compose file of the live compose project **rb-slim** (be-api-a, be-api-b, be-renderer,
be-office, fe-print), exactly as it runs on the server before the repo "stack" layout (2026-12-14). It has the project name
rb-slim, no postgres/redis and no frontends (those belong to the project resume-builder), and it joins the existing database
network as external, so it can never touch the database or its volumes, even when run without -p. It already contains the
former ~/cvotter-stack/docker-compose.stage-a.yml overlay.

be-deploy.sh uses it ONLY in its legacy "live" layout (detected when ~/cvotter-stack/stageD.vars exists and there is no
<base>/stack/layout.env), so the running services can still be redeployed or rolled back the old way until
deploy/stack/adopt.sh has moved them into the new project.

Delete this folder (and the legacy branch in be-deploy.sh / fe-deploy.sh) once adoption is done and the old
~/cvotter-stack, ~/resume-builder-backend and ~/resume-builder-frontend are retired.
