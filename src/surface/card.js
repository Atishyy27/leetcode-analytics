/**
 * A picture of your numbers to post: level, rated solves, hardest solve,
 * contest rating, and the coverage chart. Drawn on a canvas in this page and
 * handed to you as a file, so nothing is uploaded anywhere.
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});

  const W = 1200;
  const H = 630;
  const C = { bg: "#ffffff", card: "#f7f8fa", line: "#e3e6ea", fg: "#1a1a1b", dim: "#6b7280", accent: "#f0a04b", accent2: "#2f9e8f" };
  const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "—");

  /** d: { me, crossover, ratedSolved, ratedTotal, hardest, contest, curve }. Resolves to a PNG Blob. */
  function draw(d) {
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d");
    const text = (s, x, y, size, color, weight, align) => {
      g.font = `${weight || 400} ${size}px ${FONT}`;
      g.fillStyle = color;
      g.textAlign = align || "left";
      g.fillText(s, x, y);
    };

    g.fillStyle = C.bg;
    g.fillRect(0, 0, W, H);
    g.fillStyle = C.accent;
    g.fillRect(0, 0, W, 8);

    text("LeetCode", 64, 86, 26, C.dim, 500);
    text(d.me, 64, 140, 48, C.fg, 700);

    text("Half-solved at", 64, 222, 22, C.dim, 500);
    text(fmt(d.crossover), 64, 300, 84, C.fg, 700);
    text("the rating where my solved share drops below half", 64, 336, 20, C.dim, 400);

    const stats = [
      ["rated solves", fmt(d.ratedSolved)],
      ["hardest solved", fmt(d.hardest)],
      d.contest ? ["contest rating", fmt(d.contest)] : null,
    ].filter(Boolean);
    stats.forEach(([label, value], i) => {
      const x = 64 + i * 170;
      text(value, x, 420, 38, C.fg, 700);
      text(label, x, 450, 18, C.dim, 400);
    });

    // Coverage: what share of each rating band is solved.
    const bands = (d.curve || []).filter((b) => b.total > 0);
    const cx = 620, cy = 120, cw = 516, ch = 300;
    g.fillStyle = C.card;
    g.fillRect(cx - 24, cy - 56, cw + 48, ch + 120);
    text("Share of each rating band solved", cx, cy - 20, 20, C.fg, 600);
    g.strokeStyle = C.line;
    g.lineWidth = 1;
    for (const f of [0, 0.5, 1]) {
      const y = cy + ch - f * ch;
      g.beginPath();
      g.moveTo(cx, y);
      g.lineTo(cx + cw, y);
      g.stroke();
      text(`${f * 100}%`, cx + cw + 8, y + 5, 14, C.dim, 400);
    }
    if (bands.length) {
      const step = cw / bands.length;
      bands.forEach((b, i) => {
        const h = Math.max(2, (b.rate || 0) * ch);
        g.fillStyle = Number.isFinite(d.crossover) && b.bucket >= d.crossover ? C.accent2 : C.accent;
        g.fillRect(cx + i * step + 2, cy + ch - h, Math.max(2, step - 4), h);
      });
      const label = (b, i) => text(String(b.bucket), cx + i * step + step / 2, cy + ch + 24, 14, C.dim, 400, "center");
      const every = Math.ceil(bands.length / 6);
      bands.forEach((b, i) => {
        if (i % every === 0) label(b, i);
      });
    }

    g.fillStyle = C.line;
    g.fillRect(64, 540, W - 128, 1);
    text("Made with LeetCode Rating Analytics, a free Chrome extension", 64, 584, 20, C.dim, 400);
    text("problem ratings · weak topics · revision", W - 64, 584, 20, C.dim, 400, "right");

    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the picture could not be made"))), "image/png"));
  }

  function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /** A button for the Overview tab. */
  function button(get) {
    const { el } = LCA.ui;
    const note = el("span", { class: "lca-note-inline", role: "status" });
    const b = el("button", {
      class: "lca-btn",
      type: "button",
      text: "Save as image",
      onclick: async () => {
        b.disabled = true;
        note.textContent = "";
        try {
          const d = get();
          save(await draw(d), `leetcode-${d.me}-${new Date().toISOString().slice(0, 10)}.png`);
          note.textContent = "Saved. Post it with #LeetCode.";
        } catch (err) {
          note.textContent = `Could not make the picture (${(err && err.message) || err}).`;
        } finally {
          b.disabled = false;
        }
      },
    });
    return el("div", { class: "lca-row lca-share" }, [b, note]);
  }

  LCA.card = { draw: draw, button: button, W: W, H: H };
})(typeof globalThis !== "undefined" ? globalThis : self);
