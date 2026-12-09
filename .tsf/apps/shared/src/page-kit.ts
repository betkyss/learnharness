// The page kit's default stylesheet. The client loads it into every page after the theme's variables, and the agent's
// pages prompt section carries it word for word ({{page_kit_css}}), so the agent always knows the defaults it may
// override. Colors, radius and fonts come only from theme variables, so every theme works.
export const PAGE_KIT_CSS = `
/* Base */
* { box-sizing: border-box }
html, body { margin: 0; background: var(--bg); color: var(--text); font: calc(14px * var(--text-scale, 1))/1.6 var(--sans); -webkit-font-smoothing: antialiased }
body { padding: 40px 48px 64px }
.tsf-page { max-width: 1200px; margin: 0 auto; animation: tsf-in .4s cubic-bezier(.2,.7,.2,1) both }
@keyframes tsf-in { from { opacity: 0; transform: translateY(6px) } to { opacity: 1; transform: none } }

/* Text */
h1 { font-size: calc(28px * var(--text-scale, 1)); font-weight: 600; letter-spacing: -.02em; line-height: 1.2; margin: 0 0 6px }
h2 { font-size: calc(18px * var(--text-scale, 1)); font-weight: 600; letter-spacing: -.01em; margin: 0 0 6px }
h3 { font-size: calc(13px * var(--text-scale, 1)); font-weight: 600; color: var(--muted); margin: 0 0 12px }
p { margin: 0 0 10px }
a { color: var(--accent); text-decoration: none } a:hover { text-decoration: underline }
.muted { color: var(--muted) } .faint { color: var(--faint) } .small { font-size: calc(12px * var(--text-scale, 1)) } .mono { font-family: var(--mono) }
.ok { color: var(--ok) } .warn { color: var(--warn) } .bad { color: var(--bad) } .accent { color: var(--accent) }
code { font-family: var(--mono); font-size: .9em; background: var(--raised); padding: 1px 6px; border-radius: var(--radius) }
pre { font-family: var(--mono); font-size: calc(12.5px * var(--text-scale, 1)); line-height: 1.55; background: var(--panel); border: 1px solid var(--line); padding: 16px; overflow: auto; border-radius: var(--radius) }
pre code { background: none; padding: 0 }

/* Code: blocks are highlighted for you; these token colors come from the theme */
.hljs-comment, .hljs-quote { color: var(--faint); font-style: italic }
.hljs-keyword, .hljs-selector-tag, .hljs-tag, .hljs-doctag { color: var(--accent) }
.hljs-string, .hljs-regexp, .hljs-addition, .hljs-template-variable { color: var(--ok) }
.hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet { color: var(--warn) }
.hljs-title, .hljs-section, .hljs-name { color: var(--text); font-weight: 600 }
.hljs-built_in, .hljs-type, .hljs-title.class_ { color: color-mix(in srgb, var(--accent) 55%, var(--text)) }
.hljs-attr, .hljs-attribute, .hljs-property, .hljs-variable, .hljs-params { color: color-mix(in srgb, var(--ok) 45%, var(--text)) }
.hljs-meta { color: color-mix(in srgb, var(--warn) 70%, var(--text)) } .hljs-deletion { color: var(--bad) }
.hljs-emphasis { font-style: italic } .hljs-strong { font-weight: 600 }

blockquote { margin: 0; padding: 4px 0 4px 16px; border-left: 2px solid var(--accent); color: var(--muted) }
hr { border: 0; border-top: 1px solid var(--line); margin: 28px 0 }
ul, ol { margin: 0 0 10px; padding-left: 22px }

/* Layout */
.stack { display: flex; flex-direction: column; gap: 28px }
.row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center }
.spread { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px }
.grid-2, .grid-3, .grid-4 { display: grid; gap: 16px }
.grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)) }
.grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)) }
.grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)) }
@media (max-width: 820px) { .grid-3, .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)) } }
@media (max-width: 560px) { .grid-2 { grid-template-columns: minmax(0, 1fr) } body { padding: 24px } }
@media (max-width: 380px) { .grid-3, .grid-4 { grid-template-columns: minmax(0, 1fr) } }

/* Surfaces */
.card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 24px }
.card.accent { border-color: var(--accent) }
.stat .label, .stat .value, .stat .note { display: block }
.stat .label { font-size: calc(12px * var(--text-scale, 1)); font-weight: 500; color: var(--muted) }
.stat .value { font-size: calc(32px * var(--text-scale, 1)); font-weight: 600; letter-spacing: -.025em; line-height: 1.1; margin: 8px 0 4px; font-variant-numeric: tabular-nums }
.stat .note { font-size: calc(12px * var(--text-scale, 1)); color: var(--faint) }
.badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; font-size: calc(12px * var(--text-scale, 1)); font-weight: 500; line-height: 20px; color: var(--muted); background: var(--raised); border-radius: 999px; white-space: nowrap }
.badge.ok { color: var(--ok); background: color-mix(in srgb, var(--ok) 14%, transparent) }
.badge.warn { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent) }
.badge.bad { color: var(--bad); background: color-mix(in srgb, var(--bad) 14%, transparent) }
.badge.accent { color: var(--accent); background: var(--accent-soft) }
.empty { display: grid; place-items: center; text-align: center; gap: 8px; padding: 72px 20px; color: var(--muted) }

/* Data */
table { width: 100%; border-collapse: collapse; font-size: calc(13px * var(--text-scale, 1)) }
th { text-align: left; font-weight: 500; font-size: calc(12px * var(--text-scale, 1)); color: var(--muted); padding: 10px 12px; border-bottom: 1px solid var(--line) }
td { padding: 12px; border-bottom: 1px solid var(--line); vertical-align: top }
tbody tr:last-child td { border-bottom: 0 }
tbody tr:hover td { background: var(--raised) }
.num { text-align: right; font-variant-numeric: tabular-nums }
ul.list { list-style: none; margin: 0; padding: 0 } ul.list > li { padding: 14px 0; border-bottom: 1px solid var(--line) } ul.list > li:last-child { border-bottom: 0 }
dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 10px 24px; margin: 0 } dl.kv dt { color: var(--muted) } dl.kv dd { margin: 0 }
.bar { height: 6px; background: var(--raised); border-radius: 999px; overflow: hidden }
.bar > span { display: block; height: 100%; background: var(--accent); border-radius: inherit; transition: width .7s cubic-bezier(.2,.7,.2,1) }
.bar.ok > span { background: var(--ok) } .bar.warn > span { background: var(--warn) } .bar.bad > span { background: var(--bad) }
.chart { width: 100%; min-height: 120px } .chart svg { display: block; max-width: 100%; overflow: visible }
.chart .legend { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 10px; font-size: calc(12px * var(--text-scale, 1)); color: var(--muted) }
.chart .legend i { display: inline-block; width: 10px; height: 10px; margin-right: 6px; border-radius: 2px; vertical-align: -1px }

/* Buttons */
.btn { align-self: flex-start; font: inherit; font-size: calc(13px * var(--text-scale, 1)); font-weight: 500; color: var(--text); background: var(--raised); border: 1px solid var(--line); border-radius: var(--radius); padding: 8px 14px; cursor: pointer; transition: border-color .15s, color .15s, transform .1s, opacity .2s }
.btn:hover { border-color: var(--accent); color: var(--accent) } .btn:active { transform: translateY(1px) }
.btn-primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent) } .btn-primary:hover { color: var(--on-accent); filter: brightness(1.08) }
.btn.sent { opacity: .55; pointer-events: none }

/* Times: <span data-ago="1730550000000"></span> reads "3 hours ago" and stays current. Never write a calendar date. */
[data-ago] { font-variant-numeric: tabular-nums }

/* Ratings: anything with data-rate="<what it is>" gets stacked thumbs (1x to 3x either way) on hover; rated ones keep them */
[data-rate] { position: relative }
.tsf-rate { position: absolute; top: 8px; right: 8px; z-index: 5; display: flex; gap: 2px; padding: 3px; background: color-mix(in srgb, var(--panel) 88%, transparent); border: 1px solid var(--line); border-radius: 999px; opacity: 0; transform: translateY(-2px); transition: opacity .15s, transform .15s; backdrop-filter: blur(6px) }
[data-rate]:hover > .tsf-rate, .tsf-rate:has(:focus-visible) { opacity: 1; transform: none }
.tsf-rate button { display: inline-flex; align-items: center; gap: 3px; height: 24px; min-width: 24px; padding: 0 6px; font: 600 calc(11px * var(--text-scale, 1))/1 var(--sans); color: var(--faint); background: none; border: 0; border-radius: 999px; cursor: pointer; transition: color .15s, background .15s }
.tsf-rate button:hover { color: var(--text); background: var(--raised) }
.tsf-rate button svg { width: 14px; height: 14px }
.tsf-rate button.on.up { color: var(--ok); background: color-mix(in srgb, var(--ok) 16%, transparent) }
.tsf-rate button.on.down { color: var(--bad); background: color-mix(in srgb, var(--bad) 16%, transparent) }
.tsf-rate button.bump svg { animation: tsf-bump .42s cubic-bezier(.3,1.6,.5,1) }
.tsf-rate .n { min-width: 1.4em; text-align: left }
@keyframes tsf-bump { 0% { transform: scale(1) } 35% { transform: scale(1.45) rotate(-12deg) } 100% { transform: scale(1) } }
.tsf-rate .spark { position: absolute; pointer-events: none; font: 700 calc(11px * var(--text-scale, 1))/1 var(--sans); animation: tsf-spark .7s ease-out forwards }
@keyframes tsf-spark { from { opacity: 1; transform: translateY(0) } to { opacity: 0; transform: translateY(-18px) } }
img { max-width: 100%; height: auto; border-radius: var(--radius) }
::-webkit-scrollbar { width: 10px; height: 10px } ::-webkit-scrollbar-thumb { background: var(--line); border: 3px solid var(--bg); border-radius: 10px }
`.trim();
