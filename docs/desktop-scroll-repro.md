# Reproduce the desktop transcript jump

Fixture: <http://127.0.0.1:3167/chat/scroll_fixture>. It is an existing chat with eight synthetic turns, enough to exercise the normal tail window. The fixture URL alone opens the chat; **run the Playwright smoke to send** with the mocked model catalog, POST acknowledgement, and timed SSE. The actual Next page, transcript, composer and tail reads are not mocked. No provider keys or personal chat data are used.

From the worktree on macOS, with repo dependencies (including Electron) installed:

```sh
node scripts/smoke-desktop-scroll.mjs --seed
P="$PWD/.next/scroll-proof"
D="$P/home"
npm install --prefix "$P/tools" --no-audit --no-fund playwright-core@1.65.2
export LH_PLAYWRIGHT_CORE="$P/tools/node_modules/playwright-core/index.mjs"

# Start only if port 3167 is free and the isolated server isn't running yet.
env -i PATH="$PATH" HOME="$D" TMPDIR="$D/tmp" LH_DATA_DIR="$D/data" \
  LH_AUTH_FILE="$D/auth.json" LH_IGNORE_ENV_KEYS=1 NEXT_TELEMETRY_DISABLED=1 \
  NEXT_FONT_GOOGLE_MOCKED_RESPONSES="$D/fonts.cjs" \
  node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p 3167 > "$P/next.log" 2>&1 &
echo $! > "$P/next.pid"

# Run sequentially: the mocks advance the same isolated chat file.
node scripts/smoke-desktop-scroll.mjs desktop after        # type Продолжай, press Enter at bottom
node scripts/smoke-desktop-scroll.mjs desktop after click  # Send button instead
node scripts/smoke-desktop-scroll.mjs desktop after long   # multiline draft clears on acknowledgement
node scripts/smoke-desktop-scroll.mjs reading after        # scroll up before sending; passage must stay put
# Optional: LH_TEST_CHROME=/path/to/Chromium node scripts/smoke-desktop-scroll.mjs mobile after
```

Each run writes a Playwright trace ZIP and a `requestAnimationFrame`/resize geometry JSON to `.next/scroll-proof/`, even if the scroll assertion fails. Open the ZIP in [Playwright Trace Viewer](https://trace.playwright.dev/) and look at the screenshots around Enter/Send and tutor-stream arrival. In JSON, compare `y` (the same prior passage's screen position), `top` (raw `scrollTop`), and `max` (scroll range). In a sliding tail, `top` can legitimately decrease as old rows leave from above the viewport; it is not itself a measure of a visual jump.

On the original CSS, the desktop run fails on the transient history-height inflation and the reading run fails on passage displacement. The patched desktop run follows the reply without reverse movement; the reading run preserves the passage. The mobile check exercises the equivalent send and verifies mobile's original containment and anchoring settings. Stop a server you started with `kill "$(cat "$P/next.pid")"`.
