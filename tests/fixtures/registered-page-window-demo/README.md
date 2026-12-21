# Registered page window demo

Manual, frontend-only fixture for the branch that adds `registerPageWindow`. It has no
backend, dependencies, external requests, or plugin data writes. Drafts are DOM-only;
the host, not the plugin, remembers supported window layouts.

## Preview setup (coordinator, after independent review)

Use a disposable home, data root, empty auth file, and browser/Electron profile. Do
not use a real profile or learning data. Copy the fixture into the scratch data root;
there is no build or install script:

```sh
mkdir -p "$LH_DATA_DIR/plugins"
cp -R tests/fixtures/registered-page-window-demo "$LH_DATA_DIR/plugins/"
```

Run the reviewed branch against that scratch environment. In **Settings → Community
plugins**, allow community plugins in this scratch copy and enable **Registered page
window demo**. Open the sidebar if needed; choose **Window demo A**. **Window demo B**
is a second independent page; neither page needs a session or model credentials.

## Try it

1. **Same live mount (desktop):** On A, click **Open registered float**, type a
   distinctive draft in its tab, hide the right panel, and click Open again. It should
   reveal and select the same tab, preserving the draft and mount number. Do the same
   with **Open registered cover**. Neither should float, cover the main pane, or show
   Pin/Undock; the button names describe the registered fallback presentations.
2. **Compare:** Open **Registered panel**. It is a separate tab from **Registered
   float** despite sharing local ID `scratchpad`. Its **Open registered cover here**
   passes the exact page target. Open both ad hoc widgets: they are tabs on desktop,
   but only the registered openings are remembered after leaving A.
3. **Leave and return:** Hide the panel and go to B via the sidebar; nothing from A
   should appear there. Return to A. The panel should stay hidden. Reveal it and
   verify the three registered tabs return with fresh mounts and blank drafts, but
   neither ad hoc tab returns. Repeat after reloading the same scratch profile.
4. **Forget one vs. all:** Open the registered float on A and on B. In A, click
   **Open registered float** again to obtain its current opening handle, then
   **Forget this page’s float** to dispose it. Leave and return: A stays closed; B
   still restores its tab. Open A's float again, then click **Forget float on all
   pages**. Both pages should now stay closed until reopened; the same-ID registered
   panel remains. The tab's X also forgets the corresponding opening.
5. **Compatibility:** In a mobile viewport, a new registered float still floats and
   a new registered cover still covers the page until optionally pinned. Leave the
   mobile float open, then reload the same scratch profile in a desktop viewport.
   Verify the saved float restores directly as a tab without stealing focus.

**Downgrade caveat:** The new app reads historical v1 layouts and writes v2 when
needed for the new window intents. The older app cannot restore a v2 layout and
will not overwrite it; even its ordinary remembered panels won't restore from
that v2 layout until you return to a compatible build. Keep downgrade previews on
scratch profiles as well.
