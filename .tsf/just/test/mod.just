# Free tests. Nothing here calls a model or spends money.
set shell := ["bash", "-cu"]

apps := "../../apps"

# Types, shared and server tests
all: types shared server

# Type check every app
types:
    cd {{apps}}/shared && npx tsc -p .
    cd {{apps}}/tsf-server && npx tsc -p .
    cd {{apps}}/tsf-cli && npx tsc -p .
    cd {{apps}}/tsf-client && npx vue-tsc --noEmit -p .

# Shared unit tests
shared:
    cd {{apps}}/shared && npm test --silent

# The factory end to end on the faux model
server:
    cd {{apps}}/tsf-server && npm test --silent

# Template UI in a browser (Playwright, free)
ui:
    cd {{apps}}/tsf-client && npm run build --silent && node tests/ui/run.mjs && TSF_UI_DOMAIN=1 node tests/ui/run.mjs
