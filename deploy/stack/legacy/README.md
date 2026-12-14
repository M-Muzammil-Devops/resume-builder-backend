# deploy/stack/legacy - rollback path until adoption ONLY

docker-compose.rb-slim.yml is the compose file the live server used before the repo "stack" layout (2026-12-14):
project rb-slim, with ~/cvotter-stack/docker-compose.stage-a.yml on top and ~/cvotter-stack/stageD.vars.
be-deploy.sh uses it ONLY in its legacy "live" layout (detected when ~/cvotter-stack/stageD.vars exists and no
<base>/stack/layout.env), so the running services can still be redeployed/rolled back the old way until
deploy/stack/adopt.sh has moved them into the new project.

Delete this folder (and the legacy branch in be-deploy.sh / fe-deploy.sh) once adoption is done and the old
~/cvotter-stack, ~/resume-builder-backend and ~/resume-builder-frontend are retired.
