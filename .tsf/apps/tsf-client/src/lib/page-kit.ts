// The page kit: what every page gets around the agent's body html. The theme's variables, the default stylesheet
// (PAGE_KIT_CSS in @tsf/shared, which the agent's prompt also carries), declarative charts, and the bridge that sends
// button clicks to the agent. Pages render in a sandboxed iframe (scripts only, no same origin) behind a CSP that blocks
// the network.
import { PAGE_KIT_CSS, themeCss, type Theme } from "@tsf/shared";


interface ChartSpec {
  type?: "bar" | "line" | "donut";
  labels?: string[];
  values?: number[];
  series?: { name: string; values: number[] }[];
}

/** Runs inside the page's iframe. Self-contained: it's serialized with toString(). */
function kitRuntime(pageId: string) {
  const w = window as unknown as { tsf: Record<string, unknown> };
  let last = 0;
  const send = (text: unknown) => {
    const now = Date.now();
    if (now - last < 800) return;
    last = now;
    parent.postMessage({ tsf: "send", page: pageId, text: String(text) }, "*");
  };
  const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const ns = "http://www.w3.org/2000/svg";
  const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const fmt = (n: number) => (Math.abs(n) >= 1000 ? `${Math.round(n / 100) / 10}k` : String(Math.round(n * 100) / 100));

  function chart(target: Element | null, spec: ChartSpec) {
    if (!target) return;
    const palette = [css("--accent"), css("--ok"), css("--warn"), css("--muted"), css("--bad")];
    const series = spec.series?.length ? spec.series : [{ name: "", values: spec.values ?? [] }];
    const labels = spec.labels ?? series[0].values.map((_, i) => String(i + 1));
    target.innerHTML = "";
    const W = Math.max(280, Math.round(target.clientWidth || 640));
    const H = spec.type === "donut" ? 240 : Math.min(260, Math.max(160, Math.round(W * 0.32)));
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img" });
    const txt = css("--faint");
    if (spec.type === "donut") {
      const values = series[0].values;
      const count = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
      const cx = 120;
      const cy = 120;
      const r = 92;
      const width = 26;
      let angle = -Math.PI / 2;
      values.forEach((v, i) => {
        const a = (Math.max(0, v) / count) * Math.PI * 2;
        const large = a > Math.PI ? 1 : 0;
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(angle + a - 0.0001);
        const y2 = cy + r * Math.sin(angle + a - 0.0001);
        const fpath = el("path", { d: `M${x1} ${y1} A${r} ${r} 0 ${large} 1 ${x2} ${y2}`, fill: "none", stroke: palette[i % palette.length], "stroke-width": width });
        fpath.appendChild(el("title", {}, `${labels[i]}: ${v}`));
        svg.appendChild(fpath);
        angle += a;
      });
      svg.appendChild(el("text", { x: cx, y: cy + 8, "text-anchor": "middle", fill: css("--text"), "font-size": 26, "font-weight": 600 }, fmt(count)));
      labels.forEach((label, i) => {
        const y = 40 + i * 26;
        svg.appendChild(el("rect", { x: 270, y: y - 10, width: 12, height: 12, rx: 2, fill: palette[i % palette.length] }));
        svg.appendChild(el("text", { x: 292, y, fill: css("--muted"), "font-size": 13 }, `${label}  ${fmt(values[i] ?? 0)}`));
      });
      target.appendChild(svg);
      return;
    }
    const pad = { l: 40, r: 10, t: 14, b: 30 };
    const all = series.flatMap((s) => s.values);
    const max = Math.max(1, ...all);
    const min = Math.min(0, ...all);
    const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (v - min) / (max - min || 1));
    const n = labels.length || 1;
    const band = (W - pad.l - pad.r) / n;
    for (let i = 0; i <= 3; i++) {
      const v = min + ((max - min) * i) / 3;
      svg.appendChild(el("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), stroke: css("--line"), "stroke-width": 1 }));
      svg.appendChild(el("text", { x: pad.l - 8, y: y(v) + 4, "text-anchor": "end", fill: txt, "font-size": 11 }, fmt(v)));
    }
    const step = Math.ceil(n / 12);
    labels.forEach((label, i) => {
      if (i % step) return;
      svg.appendChild(el("text", { x: pad.l + band * (i + 0.5), y: H - 8, "text-anchor": "middle", fill: txt, "font-size": 11 }, label));
    });
    if (spec.type === "line") {
      series.forEach((s, si) => {
        const color = palette[si % palette.length];
        const pts = s.values.map((v, i) => `${pad.l + band * (i + 0.5)},${y(v)}`);
        if (series.length === 1)
          svg.appendChild(el("path", { d: `M${pts[0]} L${pts.join(" L")} L${pad.l + band * (s.values.length - 0.5)},${y(min)} L${pad.l + band * 0.5},${y(min)} Z`, fill: color, opacity: 0.12 }));
        svg.appendChild(el("polyline", { points: pts.join(" "), fill: "none", stroke: color, "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
        s.values.forEach((v, i) => {
          const c = el("circle", { cx: pad.l + band * (i + 0.5), cy: y(v), r: 3.5, fill: color });
          c.appendChild(el("title", {}, `${labels[i]}: ${v}`));
          svg.appendChild(c);
        });
      });
    } else {
      const gap = band * 0.28;
      const bw = (band - gap) / series.length;
      series.forEach((s, si) =>
        s.values.forEach((v, i) => {
          const top = y(Math.max(v, 0));
          const rect = el("rect", { x: pad.l + band * i + gap / 2 + bw * si, y: top, width: Math.max(1, bw - 2), height: Math.max(0, y(Math.min(v, 0)) - top), rx: 2, fill: palette[si % palette.length] });
          rect.appendChild(el("title", {}, `${s.name ? `${s.name} ` : ""}${labels[i]}: ${v}`));
          svg.appendChild(rect);
        }),
      );
    }
    target.appendChild(svg);
    if (series.length > 1) {
      const legend = document.createElement("div");
      legend.className = "legend";
      series.forEach((s, i) => {
        const item = document.createElement("span");
        item.innerHTML = `<i style="background:${palette[i % palette.length]}"></i>`;
        item.append(s.name);
        legend.appendChild(item);
      });
      target.appendChild(legend);
    }
  }

  w.tsf = { page: pageId, send, chart: (t: string | Element, spec: ChartSpec) => chart(typeof t === "string" ? document.querySelector(t) : t, spec) };
  // Hotkeys keep working after a click inside the page: keys that aren't typing go to the factory.
  document.addEventListener("keydown", (event) => {
    const t = event.target as HTMLElement;
    if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
    parent.postMessage(
      { tsf: "key", key: event.key, code: event.code, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey },
      "*",
    );
  });
  document.addEventListener("click", (event) => {
    const target = (event.target as Element).closest("[data-send]");
    if (!target) return;
    event.preventDefault();
    send(target.getAttribute("data-send"));
    target.classList.add("sent");
    setTimeout(() => target.classList.remove("sent"), 1500);
  });
  const drawAll = () =>
    document.querySelectorAll("[data-chart]").forEach((node) => {
      try {
        chart(node, JSON.parse(node.getAttribute("data-chart") || "{}"));
      } catch (err) {
        node.textContent = `Chart error: ${(err as Error).message}`;
      }
    });
  drawAll();
  let width = document.documentElement.clientWidth;
  let pending: ReturnType<typeof setTimeout> | undefined;
  addEventListener("resize", () => {
    if (document.documentElement.clientWidth === width) return;
    width = document.documentElement.clientWidth;
    clearTimeout(pending);
    pending = setTimeout(drawAll, 120);
  });
}

const fonts = (origin: string) =>
  [
    ["Inter", 400, "inter-latin-400-normal"],
    ["Inter", 500, "inter-latin-500-normal"],
    ["Inter", 600, "inter-latin-600-normal"],
    ["JetBrains Mono", 400, "jetbrains-mono-latin-400-normal"],
  ]
    .map(([family, weight, file]) => `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url("${origin}/fonts/${file}.woff2") format("woff2")}`)
    .join("");

/** The app's text scale (--text-scale in app.css), so a page's text grows and shrinks with the app's. */
const textScale = () => getComputedStyle(document.documentElement).getPropertyValue("--text-scale").trim() || "1";

/** The whole document an iframe renders for one page. */
export function pageDocument(pageId: string, html: string, theme: Theme, origin: string): string {
  // Images come from data urls or the factory's own /images/ (image_create and image_edit), made absolute here because
  // a srcdoc frame has no base url of its own.
  const csp = `default-src 'none'; img-src data: blob: ${origin}; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src ${origin}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${fonts(origin)}:root{--text-scale:${textScale()};${themeCss(theme)}}${PAGE_KIT_CSS}</style></head>
<body><main class="tsf-page">${html.replace(/(src|href)=(["'])\/images\//g, `$1=$2${origin}/images/`)}</main><script>(${kitRuntime.toString()})(${JSON.stringify(pageId)});</script></body></html>`;
}
