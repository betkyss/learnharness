// The page kit: what every page gets around the agent's body html. The theme's variables, the default stylesheet
// (PAGE_KIT_CSS in @tsf/shared, which the agent's prompt also carries), declarative charts, and the bridge that sends
// button clicks to the agent. Pages render in a sandboxed iframe (scripts only, no same origin) behind a CSP that blocks
// the network.
import { PAGE_KIT_CSS, themeCss, type Theme } from "@tsf/shared";


interface ChartSpec {
  type?: "bar" | "line" | "donut";
  /** With ago, timestamps (epoch ms) that show as "6d ago" to "today". */
  labels?: (string | number)[];
  values?: number[];
  series?: { name: string; values: number[] }[];
  /** The labels are timestamps: show them relative to now, never as dates. */
  ago?: boolean;
}

/** The ratings a page holds, by the text of each data-rate: -3 to 3. */
export type PageRatings = Record<string, number>;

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
  // Relative time, never a date: "just now", "12m ago", "3h ago", "yesterday", "4 days ago", "2 weeks ago".
  const startOfDay = (ms: number) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const daysAgo = (ms: number) => Math.round((startOfDay(Date.now()) - startOfDay(ms)) / 86_400_000);
  const ago = (ms: number) => {
    const s = (Date.now() - ms) / 1000;
    if (s < 0) {
      const f = -s;
      return f < 3600 ? `in ${Math.max(1, Math.round(f / 60))}m` : f < 86_400 ? `in ${Math.round(f / 3600)}h` : `in ${Math.round(f / 86_400)} days`;
    }
    const d = daysAgo(ms);
    if (d === 0) return s < 45 ? "just now" : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
    if (d === 1) return "yesterday";
    if (d < 14) return `${d} days ago`;
    if (d < 60) return `${Math.round(d / 7)} weeks ago`;
    if (d < 730) return `${Math.round(d / 30)} months ago`;
    return `${Math.round(d / 365)} years ago`;
  };
  const shortAgo = (ms: number) => {
    const d = daysAgo(ms);
    return d <= 0 ? "today" : d < 14 ? `${d}d ago` : d < 60 ? `${Math.round(d / 7)}w ago` : `${Math.round(d / 30)}mo ago`;
  };
  const drawTimes = () =>
    document.querySelectorAll("[data-ago]").forEach((node) => {
      const ms = Number(node.getAttribute("data-ago"));
      if (Number.isFinite(ms) && ms > 0) node.textContent = ago(ms);
    });

  function chart(target: Element | null, spec: ChartSpec) {
    if (!target) return;
    const palette = [css("--accent"), css("--ok"), css("--warn"), css("--muted"), css("--bad")];
    const series = spec.series?.length ? spec.series : [{ name: "", values: spec.values ?? [] }];
    // An ago chart reads in one unit, set by its oldest point: days under two weeks back, weeks beyond.
    const raw = spec.labels ?? series[0].values.map((_, i) => String(i + 1));
    const oldest = spec.ago ? Math.max(0, ...raw.map((l) => (Number(l) > 0 ? daysAgo(Number(l)) : 0))) : 0;
    const weekAgo = (ms: number) => {
      const d = daysAgo(ms);
      return d <= 0 ? "today" : d < 7 ? "this week" : `${Math.round(d / 7)}w ago`;
    };
    const labels = raw.map((l) => (spec.ago && Number(l) > 0 ? (oldest >= 14 ? weekAgo(Number(l)) : shortAgo(Number(l))) : String(l)));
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
    // As many axis labels as fit: about one per 64 px.
    const step = Math.ceil(n / Math.max(2, Math.min(12, Math.floor((W - pad.l - pad.r) / 64))));
    // Relative labels round ("4w ago" for a week of days): the axis shows each one once, where it starts.
    let shown = "";
    labels.forEach((label, i) => {
      if (i % step || (spec.ago && label === shown)) return;
      shown = label;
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

  // Ratings: stacked thumbs on everything with data-rate. A press posts the new weight to the factory, which saves it as
  // a user preference; the factory posts the page's ratings back in, so every open screen agrees.
  let ratings: Record<string, number> = {};
  const thumb = (down: boolean) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${down ? ' style="transform: scaleY(-1)"' : ""}><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>`;
  const next = (current: number, direction: number) => (current === 0 || Math.sign(current) !== direction ? direction : Math.abs(current) >= 3 ? 0 : current + direction);
  const paint = (box: HTMLElement, weight: number) => {
    const [up, down] = box.querySelectorAll("button");
    box.classList.toggle("rated", weight !== 0);
    for (const [button, on, n] of [
      [up, weight > 0, weight],
      [down, weight < 0, -weight],
    ] as const) {
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
      (button.querySelector(".n") as HTMLElement).textContent = on ? `${n}x` : "";
    }
  };
  const drawRatings = () =>
    document.querySelectorAll<HTMLElement>("[data-rate]").forEach((node) => {
      const text = (node.getAttribute("data-rate") || "").trim();
      if (!text) return;
      let box = node.querySelector<HTMLElement>(":scope > .tsf-rate");
      if (!box) {
        box = document.createElement("div");
        box.className = "tsf-rate";
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", `Rate: ${text}`);
        box.innerHTML = `<button class="up" title="More like this">${thumb(false)}<span class="n"></span></button><button class="down" title="Less like this">${thumb(true)}<span class="n"></span></button>`;
        box.querySelectorAll("button").forEach((button, i) =>
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            const direction = i === 0 ? 1 : -1;
            const weight = next(ratings[text] ?? 0, direction);
            ratings[text] = weight;
            paint(box!, weight);
            button.classList.remove("bump");
            void button.offsetWidth;
            if (weight !== 0) {
              button.classList.add("bump");
              const spark = document.createElement("span");
              spark.className = "spark";
              spark.textContent = `${weight > 0 ? "+" : "-"}${Math.abs(weight)}x`;
              spark.style.color = weight > 0 ? css("--ok") : css("--bad");
              spark.style.left = `${button.offsetLeft + 4}px`;
              spark.style.top = "-6px";
              box!.appendChild(spark);
              setTimeout(() => spark.remove(), 700);
            }
            parent.postMessage({ tsf: "rate", page: pageId, text, weight }, "*");
          }),
        );
        node.appendChild(box);
      }
      paint(box, ratings[text] ?? 0);
    });
  addEventListener("message", (event) => {
    if (event.source === parent && event.data?.tsf === "facts") {
      const { episode, facts } = event.data;
      if (!/^[a-f0-9]{20}$/.test(episode)) return;
      const slot = document.querySelector<HTMLElement>(`[data-facts="${episode}"]`);
      if (!slot) return;
      slot.replaceChildren();
      if (!facts) {
        slot.textContent = "Не удалось загрузить эпизод. Открой его ещё раз.";
        delete slot.dataset.loaded;
        return;
      }
      const labels = { facts: "Что произошло", tutor: "LearnHarness", learner: "Твоя реакция", ending: "Чем закончилось", helped: "Что помогло" };
      for (const [k,label] of Object.entries(labels)) {
        const value = facts[k];
        if (!value || value === "Недостаточно данных") continue;
        const line = document.createElement("p"), strong = document.createElement("b");
        strong.textContent = label;
        line.append(strong, " ", value);
        slot.append(line);
      }
      return;
    }
    if (event.source === parent && event.data?.tsf === "episode-states") {
      document.querySelectorAll<HTMLElement>("[data-discussion]").forEach(node => {
        const status = event.data.states[node.dataset.discussion!];
        node.querySelectorAll<HTMLButtonElement>("[data-past]").forEach(b => {
          if (event.data.states[b.dataset.past!] === "Тикет удалён") {
            b.textContent = "Тикет удалён";
            const bind = b.parentElement?.querySelector<HTMLButtonElement>("[data-bind]");
            if (bind) bind.disabled = true;
            b.disabled = true;
          }
        });
        const action = node.querySelector<HTMLButtonElement>("[data-discuss]");
        if (!action) return;
        action.dataset.open = status ? "1" : "";
        node.querySelector<HTMLElement>("[data-status]")!.textContent = status ?? "";
        action.hidden = action.disabled = status === "Тикет удалён";
        action.textContent = status ? "Открыть тикет" : "Разобрать с агентом";
        action.title = status ? "" : "Создать тикет и запросить платный ответ агента";
      });
      return;
    }
    const payload = event.data as { tsf?: string; ratings?: Record<string, number> };
    if (event.source !== parent || payload?.tsf !== "ratings" || !payload.ratings) return;
    ratings = { ...payload.ratings };
    drawRatings();
  });

  w.tsf = { page: pageId, send, ago, chart: (t: string | Element, spec: ChartSpec) => chart(typeof t === "string" ? document.querySelector(t) : t, spec) };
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
    const action = (event.target as Element).closest<HTMLElement>("[data-discuss],[data-bind],[data-past]");
    if (action && event.isTrusted && pageId.startsWith("learning-friction-")) {
      const group = action.closest<HTMLElement>("[data-group]");
      if (!group) return;
      const op = action.dataset.bind ? "bind" : action.dataset.past ? "past" : action.dataset.open ? "open" : "discuss";
      const choice = action.dataset.bind ?? (action.dataset.past ?? group.dataset.discussion)?.split(":").at(-1);
      const run = group.closest<HTMLElement>("[data-run]")?.dataset.run;
      parent.postMessage({ tsf: "group", text: [op,group.dataset.group,choice,run].join("/") }, "*");
      return;
    }
    const report = (event.target as Element).closest("[data-learning]");
    if (report && event.isTrusted && pageId.startsWith("learning-friction-")) {
      parent.postMessage({ tsf: "learning", text: report.getAttribute("data-learning") }, "*");
      return;
    }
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
  drawTimes();
  drawRatings();
  setInterval(drawTimes, 30_000);
  if (pageId.startsWith("learning-friction-")) {
    const groups = document.querySelectorAll<HTMLElement>(".friction .problem");
    const count = (n: number) => n % 100 >= 11 && n % 100 <= 14 ? "эпизодов" :
      n % 10 === 1 ? "эпизод" : [2,3,4].includes(n % 10) ? "эпизода" : "эпизодов";
    function filter(group: HTMLElement, expand = false) {
      const key = document.querySelector<HTMLInputElement>('input[name="outcome"]:checked')?.value ?? "all";
      const entries = [...group.querySelectorAll<HTMLElement>(".episode")];
      const hits = entries.filter(e => key === "all" || e.dataset.outcome === key);
      group.closest<HTMLElement>(".card")!.hidden = hits.length === 0;
      const visible = expand ? entries : hits;
      for (const entry of entries) entry.hidden = !visible.includes(entry);
      const titles = [...new Set(visible.map(e => e.querySelector(".lesson")!.textContent))];
      group.querySelector("[data-lessons]")!.textContent = (titles[0] ?? "") + (titles.length > 1 ? " и ещё " + (titles.length-1) : "");
      const n = entries.length;
      group.querySelector("[data-count]")!.textContent = (hits.length === n ? "" : hits.length + " из ") + n + " " + count(n);
      const more = group.querySelector<HTMLButtonElement>("[data-extra]")!;
      more.hidden = hits.length === n || expand;
      more.textContent = "Показать ещё " + (n - hits.length);
    }
    document.querySelectorAll('input[name="outcome"]').forEach(input =>
      input.addEventListener("change", () => groups.forEach(g => filter(g))));
    groups.forEach(g => {
      g.querySelector("[data-extra]")?.addEventListener("click", () => filter(g, true));
      g.querySelectorAll<HTMLElement>("[data-facts]").forEach(slot => {
        const detail = slot.closest("details")!;
        detail.addEventListener("toggle", () => {
          if (!detail.open || slot.dataset.loaded) return;
          slot.dataset.loaded = "1";
          slot.textContent = "Загружаю эпизод…";
          parent.postMessage({ tsf: "facts", text: slot.dataset.facts }, "*");
        });
      });
    });
  }
  const current = document.querySelector<HTMLElement>("[data-current-episode]");
  if (current && pageId.startsWith("learning-friction-")) {
    current.querySelector("details.evidence")?.setAttribute("open", "");
    requestAnimationFrame(() => current.scrollIntoView({ block: "start" }));
  }
  parent.postMessage({ tsf: "ready", page: pageId }, "*");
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
