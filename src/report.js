(function () {
  let cachedFontsCss = null;

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getBrand() {
    const b = window.GymBrand || {};
    return {
      name: (b.gymName || "Private Fitness Studio").trim(),
      tagline: (b.tagline || "Personal Training & Analytics").trim(),
      logo: b.effectiveLogo || b.logoDataUrl || "",
      accent: (b.colors && b.colors.accent) || "#A97C3C"
    };
  }

  function brandLogoHtml(brand, size = 38) {
    return brand.logo
      ? `<img src="${brand.logo}" style="width:${size}px;height:${size}px;object-fit:contain;border-radius:8px;flex-shrink:0;" />`
      : "";
  }

  function calc1RM(weight, reps) {
    const w = Number(weight) || 0;
    const r = Number(reps) || 0;
    return r <= 1 ? w : w * (1 + r / 30);
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function loadEmbeddedFontCss() {
    if (cachedFontsCss !== null) return cachedFontsCss;
    const weights = [
      { file: "./assets/fonts/YekanBakh-Regular.woff2", weight: 400 },
      { file: "./assets/fonts/YekanBakh-Bold.woff2", weight: 700 }
    ];
    let css = "";
    for (const w of weights) {
      try {
        const res = await fetch(w.file);
        if (res.ok) {
          const b64 = arrayBufferToBase64(await res.arrayBuffer());
          css += `@font-face {
            font-family: "YekanBakh";
            src: url("data:font/woff2;base64,${b64}") format("woff2");
            font-weight: ${w.weight};
            font-style: normal;
          }\n`;
        }
      } catch (_) {}
    }
    cachedFontsCss = css;
    return css;
  }

  function buildPrintSvg(points, seriesDefs, height = 165) {
    if (!points || !points.length) {
      return `<div class="empty-chart">داده کافی برای رسم نمودار ثبت نشده است.</div>`;
    }
    const W = 440, H = height, padL = 38, padR = 16, padT = 22, padB = 26;
    const allVals = [];
    for (const s of seriesDefs) {
      for (const p of points) {
        if (typeof p[s.key] === "number" && !isNaN(p[s.key])) allVals.push(p[s.key]);
      }
    }
    if (!allVals.length) return `<div class="empty-chart">داده‌ای ثبت نشده است.</div>`;

    let minV = Math.min(...allVals);
    let maxV = Math.max(...allVals);
    if (minV === maxV) { minV -= 2; maxV += 2; }
    const margin = (maxV - minV) * 0.18;
    minV = Math.max(0, minV - margin);
    maxV = maxV + margin;

    const xAt = i => points.length === 1 ? (padL + W - padR) / 2 : padL + (i * (W - padL - padR)) / (points.length - 1);
    const yAt = v => padT + ((maxV - v) / (maxV - minV)) * (H - padT - padB);

    let grid = "";
    for (let i = 0; i <= 3; i++) {
      const val = minV + ((maxV - minV) * i) / 3;
      const y = yAt(val);
      grid += `<line class="svg-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />
        <text class="svg-axis" x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${val.toFixed(1)}</text>`;
    }

    let body = "";
    seriesDefs.forEach((s, si) => {
      const coords = points.map((p, i) => [xAt(i), yAt(p[s.key]), p[s.key]]);
      const dLine = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(" ");
      if (si === 0 && coords.length > 1) {
        const areaD = `${dLine} L${coords[coords.length - 1][0].toFixed(1)},${H - padB} L${coords[0][0].toFixed(1)},${H - padB} Z`;
        body += `<path class="svg-area-${s.cls}" d="${areaD}" />`;
      }
      body += `<path class="svg-line-${s.cls}" d="${dLine}" fill="none" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} />`;

      coords.forEach((c, idx) => {
        const showLabel = points.length <= 7 || idx === 0 || idx === points.length - 1 || idx % Math.ceil(points.length / 5) === 0;
        const cx = c[0].toFixed(1), cy = c[1].toFixed(1);
        if (s.shape === "square") {
          body += `<rect class="svg-dot-${s.cls}" x="${(c[0] - 3.2).toFixed(1)}" y="${(c[1] - 3.2).toFixed(1)}" width="6.4" height="6.4" />`;
        } else if (s.shape === "diamond") {
          body += `<polygon class="svg-dot-${s.cls}" points="${cx},${(c[1] - 4.2).toFixed(1)} ${(c[0] + 4.2).toFixed(1)},${cy} ${cx},${(c[1] + 4.2).toFixed(1)} ${(c[0] - 4.2).toFixed(1)},${cy}" />`;
        } else {
          body += `<circle class="svg-dot-${s.cls}" cx="${cx}" cy="${cy}" r="3.5" />`;
        }
        if (showLabel) {
          body += `<text class="svg-val-${s.cls}" x="${cx}" y="${(c[1] - 7).toFixed(1)}" text-anchor="middle">${Number(c[2]).toFixed(1)}</text>`;
        }
      });
    });

    const step = Math.max(1, Math.ceil(points.length / 6));
    let xLabels = "";
    points.forEach((p, i) => {
      if (i % step === 0 || i === points.length - 1) {
        xLabels += `<text class="svg-axis" x="${xAt(i).toFixed(1)}" y="${H - 7}" text-anchor="middle">${esc(p.label)}</text>`;
      }
    });

    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">${grid}${body}${xLabels}</svg>`;
  }

  function buildGauge(title, value, min, max, zones, statusText, desc) {
    if (value === null || value === undefined || isNaN(value)) {
      return `<div class="gauge-card"><div class="gauge-head"><span>${esc(title)}</span><b>—</b></div><div class="gauge-desc">داده کافی ثبت نشده است.</div></div>`;
    }
    const clamped = Math.max(min, Math.min(max, value));
    const pct = ((clamped - min) / (max - min)) * 100;
    const segs = zones.map(z => {
      const w = ((z.to - z.from) / (max - min)) * 100;
      return `<div class="g-seg g-${z.cls}" style="width:${w.toFixed(1)}%"></div>`;
    }).join("");

    return `
      <div class="gauge-card">
        <div class="gauge-head">
          <span>${esc(title)}</span>
          <span class="mono"><b>${value.toFixed(2).replace(/\.00$/, "")}</b> <small class="g-status">(${esc(statusText)})</small></span>
        </div>
        <div class="gauge-track">${segs}<div class="gauge-pin" style="right:${pct.toFixed(1)}%"></div></div>
        <div class="gauge-desc">${esc(desc)}</div>
      </div>`;
  }

  function bmiStatus(bmi) {
    if (bmi < 18.5) return ["کمبود وزن", "نیاز به افزایش کالری و عضله‌سازی تدریجی"];
    if (bmi < 25) return ["محدوده طبیعی", "وزن متناسب با قد در محدوده استاندارد"];
    if (bmi < 30) return ["اضافه‌وزن", "تمرکز بر چربی‌سوزی همراه با حفظ توده عضلانی"];
    return ["نیاز به مداخله", "اولویت با کاهش تدریجی چربی و پایش متابولیک"];
  }

  function whtrStatus(w) {
    if (w < 0.43) return ["لاغر", "نسبت دور کمر به قد پایین‌تر از میانگین"];
    if (w < 0.5) return ["ایده‌آل سلامت", "کمترین ریسک قلبی-متابولیک (زیر ۰.۵۰)"];
    if (w < 0.58) return ["هشدار چربی شکمی", "بهبود تغذیه و هوازی برای کاهش چربی مرکزی"];
    return ["ریسک بالا", "نیازمند برنامه منظم کاهش دور شکم"];
  }

  function visceralStatus(v) {
    if (v <= 9) return ["سالم و استاندارد", "سطح چربی احشایی در محدوده ایمن (۱ تا ۹)"];
    if (v <= 14) return ["بالاتر از نرمال", "نیاز به کنترل کربوهیدرات تصفیه‌شده و استمرار تمرین"];
    return ["زیاد / نیازمند توجه", "اولویت اول کاهش چربی احشایی در دوره پیش‌رو"];
  }

  function formatDelta(val, unit, invertGood = false) {
    if (val === null || isNaN(val)) return `<span class="delta-flat">ثبت اول</span>`;
    const sign = val > 0 ? "+" : "";
    if (Math.abs(val) < 0.05) return `<span class="delta-flat">بدون تغییر</span>`;
    const good = (val > 0) !== invertGood;
    return `<span class="${good ? "delta-good" : "delta-warn"} mono">${sign}${val.toFixed(1)} ${unit}</span>`;
  }

  function sharedStyles(fontCss, accent) {
    return `
      ${fontCss}
      @page { size: A4 portrait; margin: 11mm; }
      :root {
        --paper: #FFFFFF; --page-bg: #ECEEF2; --ink: #171A21; --muted: #5A6270;
        --border: #DCE0E8; --soft-bg: #F7F8FA; --header-bg: #141821; --header-ink: #FFFFFF;
        --accent: ${accent}; --accent-soft: #FBF5EC; --good: #1F8A5B; --warn: #C74642; --blue: #2F6DB3;
      }
      body.bw {
        --ink: #000; --muted: #333; --border: #999; --soft-bg: #FFF;
        --header-bg: #FFF; --header-ink: #000; --accent: #000; --accent-soft: #F3F3F3;
        --good: #000; --warn: #000; --blue: #000;
      }
      * { box-sizing: border-box; font-family: "YekanBakh", Tahoma, sans-serif; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; background: var(--page-bg); color: var(--ink); line-height: 1.55; font-size: 11.5px; }
      .mono { font-variant-numeric: tabular-nums; }
      .muted { color: var(--muted); }
      .toolbar { position: sticky; top: 0; z-index: 50; background: #141821; color: #F4F5F7; padding: 12px 20px; display: flex; justify-content: center; align-items: center; gap: 12px; flex-wrap: wrap; box-shadow: 0 6px 20px rgba(0,0,0,0.22); }
      .tb-btn { background: #252B38; color: #F4F5F7; border: 1px solid rgba(255,255,255,0.16); padding: 8px 15px; border-radius: 9px; font-size: 12.5px; font-weight: 700; cursor: pointer; }
      .tb-btn.active { background: var(--accent); color: #0B0D11; border-color: var(--accent); }
      .tb-btn.print { background: #3CA374; color: #FFF; border-color: #3CA374; }
      .page { width: 210mm; min-height: 297mm; margin: 16px auto; background: var(--paper); padding: 13mm; border-radius: 8px; box-shadow: 0 12px 34px rgba(0,0,0,0.12); page-break-after: always; break-after: page; display: flex; flex-direction: column; }
      .page:last-of-type { page-break-after: auto; break-after: auto; }
      .hero { background: var(--header-bg); color: var(--header-ink); border: 1.5px solid var(--header-bg); border-radius: 12px; padding: 15px 19px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; border-bottom: 3px solid var(--accent); }
      body.bw .hero { border: 2px solid #000; }
      .hero-brand { font-size: 18px; font-weight: 700; letter-spacing: 0.4px; color: var(--accent); }
      body.bw .hero-brand { color: #000; }
      .hero-sub { font-size: 11px; opacity: 0.85; margin-top: 2px; }
      .hero-athlete { text-align: left; }
      .hero-name { font-size: 16px; font-weight: 700; }
      .hero-meta { font-size: 11px; opacity: 0.85; margin-top: 2px; }
      .sec-title { font-size: 13px; font-weight: 700; color: var(--accent); border-bottom: 1.5px solid var(--border); padding-bottom: 5px; margin: 14px 0 10px; display: flex; justify-content: space-between; align-items: center; }
      body.bw .sec-title { border-bottom: 1.5px solid #000; }
      .grid-6 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; margin-bottom: 12px; }
      .grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 9px; margin-bottom: 12px; }
      .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 12px; }
      .grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-bottom: 12px; }
      .kpi { background: var(--soft-bg); border: 1px solid var(--border); border-top: 3px solid var(--accent); border-radius: 10px; padding: 10px 12px; break-inside: avoid; }
      .kpi .lbl { font-size: 10.5px; color: var(--muted); }
      .kpi .val { font-size: 16.5px; font-weight: 700; color: var(--ink); margin: 2px 0; }
      .kpi .sub { font-size: 10.5px; }
      .delta-good { color: var(--good); font-weight: 700; }
      .delta-warn { color: var(--warn); font-weight: 700; }
      .delta-flat { color: var(--muted); }
      .card { background: var(--soft-bg); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; break-inside: avoid; }
      .card-head { display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 11.5px; margin-bottom: 6px; }
      .small-tag { font-size: 10px; font-weight: 400; color: var(--muted); }
      .gauge-card { background: var(--soft-bg); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; break-inside: avoid; }
      .gauge-head { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 7px; }
      .g-status { color: var(--accent); font-weight: 700; }
      .gauge-track { position: relative; height: 9px; border-radius: 99px; overflow: visible; display: flex; background: #E2E6EE; margin-bottom: 7px; }
      .g-seg { height: 100%; }
      .g-seg:first-child { border-radius: 0 99px 99px 0; }
      .g-seg:last-child { border-radius: 99px 0 0 99px; }
      .g-low { background: #6CA0E0; } .g-ok { background: #36A677; } .g-mid { background: #DDA14B; } .g-high { background: #D85A56; }
      body.bw .g-low { background: #DCDCDC; } body.bw .g-ok { background: #A8A8A8; } body.bw .g-mid { background: #666; } body.bw .g-high { background: #222; }
      .gauge-pin { position: absolute; top: -4px; width: 15px; height: 15px; transform: translateX(50%); border-radius: 50%; background: #FFF; border: 3px solid #141821; }
      .gauge-desc { font-size: 10px; color: var(--muted); }
      .insight-box { background: var(--accent-soft); border: 1px solid var(--border); border-right: 4px solid var(--accent); border-radius: 10px; padding: 11px 14px; margin-top: 4px; break-inside: avoid; }
      .insight-box ul { margin: 4px 0 0; padding-right: 16px; }
      .insight-box li { margin-bottom: 5px; font-size: 11px; }
      .chart-svg { width: 100%; height: auto; display: block; overflow: visible; }
      .empty-chart { text-align: center; color: var(--muted); padding: 28px 8px; font-size: 11px; }
      .svg-grid { stroke: #DFE3EB; stroke-dasharray: 3,3; stroke-width: 1; }
      .svg-axis { fill: #666E7D; font-size: 9.5px; }
      .svg-line-gold { stroke: #A97C3C; } .svg-area-gold { fill: rgba(169,124,60,0.13); } .svg-dot-gold { fill: #FFF; stroke: #A97C3C; stroke-width: 2; } .svg-val-gold { fill: #7D5A28; font-size: 9.5px; font-weight: 700; }
      .svg-line-green { stroke: #1F8A5B; } .svg-area-green { fill: rgba(31,138,91,0.12); } .svg-dot-green { fill: #FFF; stroke: #1F8A5B; stroke-width: 2; } .svg-val-green { fill: #186A46; font-size: 9.5px; font-weight: 700; }
      .svg-line-red { stroke: #C74642; } .svg-area-red { fill: rgba(199,70,66,0.12); } .svg-dot-red { fill: #FFF; stroke: #C74642; stroke-width: 2; } .svg-val-red { fill: #9D322F; font-size: 9.5px; font-weight: 700; }
      .svg-line-blue { stroke: #2F6DB3; } .svg-area-blue { fill: rgba(47,109,179,0.12); } .svg-dot-blue { fill: #FFF; stroke: #2F6DB3; stroke-width: 2; } .svg-val-blue { fill: #23548B; font-size: 9.5px; font-weight: 700; }
      body.bw .svg-grid { stroke: #CCC; } body.bw .svg-axis { fill: #222; }
      body.bw .svg-line-gold, body.bw .svg-line-red, body.bw .svg-line-blue { stroke: #000; } body.bw .svg-line-green { stroke: #444; }
      body.bw .svg-area-gold, body.bw .svg-area-green, body.bw .svg-area-red, body.bw .svg-area-blue { fill: rgba(0,0,0,0.06); }
      body.bw .svg-dot-gold, body.bw .svg-dot-red, body.bw .svg-dot-blue { fill: #FFF; stroke: #000; } body.bw .svg-dot-green { fill: #000; stroke: #000; }
      body.bw .svg-val-gold, body.bw .svg-val-green, body.bw .svg-val-red, body.bw .svg-val-blue { fill: #000; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 12px; }
      tr { break-inside: avoid; page-break-inside: avoid; }
      th, td { border: 1px solid var(--border); padding: 6px 8px; text-align: right; }
      th { background: var(--soft-bg); font-weight: 700; color: var(--ink); }
      body.bw th { background: #EFEFEF; border-color: #666; } body.bw td { border-color: #999; }
      .plan-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; margin-bottom: 12px; }
      .plan-card { background: var(--soft-bg); border: 1px solid var(--border); border-radius: 9px; padding: 9px 11px; break-inside: avoid; }
      .plan-day-title { font-weight: 700; color: var(--accent); font-size: 11.5px; margin-bottom: 5px; border-bottom: 1px solid var(--border); padding-bottom: 3px; }
      .plan-ex-list { margin: 0; padding-right: 16px; font-size: 10.5px; }
      .plan-ex-list li { margin-bottom: 3px; }
      .tag { display: inline-block; padding: 1px 7px; border-radius: 5px; font-size: 10px; font-weight: 700; border: 1px solid var(--border); }
      .tag-ok { color: var(--good); background: rgba(31,138,91,0.09); }
      .tag-warn { color: var(--warn); background: rgba(199,70,66,0.09); }
      .tag-muted { color: var(--muted); background: var(--soft-bg); }
      .footer-sign { margin-top: auto; padding-top: 12px; border-top: 1px dashed var(--border); display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted); }
      .legend-inline { font-size: 10px; color: var(--muted); font-weight: 400; }
      @media print {
        body { background: #FFF; }
        .toolbar { display: none !important; }
        .page { width: auto; min-height: auto; margin: 0; padding: 0; border-radius: 0; box-shadow: none; }
      }
    `;
  }

  function toolbarHtml() {
    return `
      <div class="toolbar">
        <span style="font-size:12.5px;opacity:0.85;">پیش‌نمایش چاپ A4:</span>
        <button id="btnColor" class="tb-btn active" onclick="setMode('color')">حالت رنگی لوکس</button>
        <button id="btnBW" class="tb-btn" onclick="setMode('bw')">حالت سیاه‌وسفید (چاپ اقتصادی)</button>
        <button class="tb-btn print" onclick="window.print()">چاپ / ذخیره PDF</button>
      </div>`;
  }

  function modeScript() {
    return `<script>
      function setMode(mode) {
        document.body.classList.toggle("bw", mode === "bw");
        document.getElementById("btnColor").classList.toggle("active", mode === "color");
        document.getElementById("btnBW").classList.toggle("active", mode === "bw");
      }
    </script>`;
  }

  // ==================== ۱. گزارش کامل بادی آنالیز و پیشرفت ====================
  window.buildArmanA4Report = async function ({ student, metrics, workouts, plans, schedule, todayShamsi }) {
    const brand = getBrand();
    const fontCss = await loadEmbeddedFontCss();
    const s = student;
    const ascM = [...(metrics || [])].reverse();
    const latest = metrics && metrics.length ? metrics[0] : null;
    const first = metrics && metrics.length ? metrics[metrics.length - 1] : null;
    const hasCompare = metrics && metrics.length >= 2;

    const hVal = latest && latest.height_cm > 0 ? latest.height_cm : (s.height_cm || 0);
    const ageVal = latest && latest.age > 0 ? latest.age : (s.age || 0);
    const bmiVal = latest && hVal > 0 ? latest.weight_kg / Math.pow(hVal / 100, 2) : null;
    const whtrVal = latest && hVal > 0 && latest.waist_cm > 0 ? latest.waist_cm / hVal : null;
    const viscVal = latest && latest.visceral_fat > 0 ? latest.visceral_fat : null;

    const fatMass = latest && latest.weight_kg > 0 && latest.pbf_percent > 0 ? (latest.weight_kg * latest.pbf_percent) / 100 : null;
    const leanMass = latest && fatMass !== null ? latest.weight_kg - fatMass : null;
    const smmPct = latest && latest.weight_kg > 0 && latest.smm_kg > 0 ? (latest.smm_kg / latest.weight_kg) * 100 : null;

    const allSess = (schedule && schedule.sessions) || [];
    const freezes = (schedule && schedule.freezes) || [];
    const presentCnt = allSess.filter(x => x.attendance === "حاضر").length;
    const absentCnt = allSess.filter(x => x.attendance === "غایب").length;
    const cancelledCnt = allSess.filter(x => x.attendance === "لغو").length;
    const pastUnmarked = allSess.filter(x => x.attendance === "ثبت‌نشده" && x.is_past).length;
    const completedTotal = presentCnt + pastUnmarked;
    const denom = completedTotal + absentCnt;
    const attendanceRate = denom > 0 ? Math.round((completedTotal / denom) * 100) : null;

    const byEx = {};
    [...(workouts || [])].reverse().forEach(w => {
      if (!byEx[w.exercise]) byEx[w.exercise] = [];
      byEx[w.exercise].push(w);
    });
    const exSummaries = Object.entries(byEx).map(([name, list]) => {
      const f = list[0], l = list[list.length - 1];
      const f1 = calc1RM(f.weight, f.reps);
      const l1 = calc1RM(l.weight, l.reps);
      const pr = Math.max(...list.map(x => Number(x.weight) || 0));
      const pct = f1 > 0 ? ((l1 - f1) / f1) * 100 : 0;
      return { name, count: list.length, startW: f.weight, endW: l.weight, pr, f1, l1, pct, list };
    }).sort((a, b) => b.count - a.count || b.pct - a.pct);

    const totalVolume = (workouts || []).reduce((acc, w) => acc + w.sets * w.reps * w.weight, 0);
    const trackedMulti = exSummaries.filter(e => e.count >= 2);
    const avgStrengthGain = trackedMulti.length
      ? trackedMulti.reduce((acc, e) => acc + e.pct, 0) / trackedMulti.length
      : (exSummaries.length ? exSummaries.reduce((acc, e) => acc + e.pct, 0) / exSummaries.length : null);
    const topEx = trackedMulti.length
      ? [...trackedMulti].sort((a, b) => b.pct - a.pct)[0]
      : (exSummaries[0] || null);

    const insights = [];
    if (hasCompare) {
      const dW = latest.weight_kg - first.weight_kg;
      const dM = latest.smm_kg - first.smm_kg;
      const dF = latest.pbf_percent - first.pbf_percent;
      const dWaist = latest.waist_cm - first.waist_cm;
      if (dF < -0.5 && dM >= 0) {
        insights.push(`<b>ریکامپوزیشن مثبت بدنی:</b> کاهش هم‌زمان درصد چربی (${dF.toFixed(1)}%) همراه با حفظ یا افزایش توده عضلانی (+${dM.toFixed(1)} kg).`);
      } else if (dW < -0.5 && dM >= -0.3) {
        insights.push(`<b>چربی‌سوزی باکیفیت:</b> کاهش ${Math.abs(dW).toFixed(1)} کیلوگرم وزن همراه با حفظ توده عضلانی (تغییر SMM: ${dM >= 0 ? "+" : ""}${dM.toFixed(1)} kg).`);
      } else if (dM > 0.4) {
        insights.push(`<b>روند عضله‌سازی فعال:</b> توده عضلانی اسکلتی ${dM.toFixed(1)} کیلوگرم افزایش یافته است${dWaist <= 0.5 ? " بدون افزایش محسوس در دور شکم." : "."}`);
      } else {
        insights.push(`<b>روند ترکیب بدنی:</b> تغییر وزن از ${first.recorded_date} تا ${latest.recorded_date} برابر ${dW >= 0 ? "+" : ""}${dW.toFixed(1)} کیلوگرم و تغییر چربی ${dF >= 0 ? "+" : ""}${dF.toFixed(1)}% بوده است.`);
      }
      if (dWaist < -1) insights.push(`<b>کاهش سایز مرکزی:</b> دور شکم ${Math.abs(dWaist).toFixed(1)} سانتی‌متر کاهش داشته است.`);
    } else if (latest) {
      insights.push(`<b>ثبت خط مبنا (Baseline):</b> اولین آنالیز در تاریخ ${latest.recorded_date} ثبت شده است${fatMass !== null ? ` (توده چربی تخمینی: ${fatMass.toFixed(1)} kg | توده بدون چربی: ${leanMass.toFixed(1)} kg${smmPct !== null ? ` | نسبت عضله به وزن: ${smmPct.toFixed(1)}%` : ""})` : ""}.`);
    }
    if (whtrVal !== null) {
      const [st] = whtrStatus(whtrVal);
      insights.push(`<b>شاخص متابولیک کمر به قد (WHtR):</b> عدد فعلی ${whtrVal.toFixed(2)} (${st}).`);
    }
    if (avgStrengthGain !== null && exSummaries.length) {
      insights.push(`<b>پایش اضافه بار پیشرونده:</b> میانگین تغییر قدرت تخمینی (1RM) برابر <b>${avgStrengthGain >= 0 ? "+" : ""}${avgStrengthGain.toFixed(1)}%</b> و حجم کل جابه‌جاشده <b>${totalVolume >= 1000 ? (totalVolume / 1000).toFixed(1) + " تن" : totalVolume.toFixed(0) + " کیلوگرم"}</b> است.${topEx ? ` بیشترین پیشرفت در حرکت «${esc(topEx.name)}» (${topEx.pct >= 0 ? "+" : ""}${topEx.pct.toFixed(1)}%).` : ""}`);
    }
    if (attendanceRate !== null) {
      insights.push(`<b>نظم و استمرار تمرینی:</b> نرخ حضور ${attendanceRate}% (${completedTotal} جلسه انجام‌شده از ${denom} جلسه).`);
    }

    const weightSvg = buildPrintSvg(ascM.map(m => ({ label: m.recorded_date.slice(5), v: m.weight_kg })), [{ key: "v", cls: "gold", shape: "circle" }]);
    const smmSvg = buildPrintSvg(ascM.map(m => ({ label: m.recorded_date.slice(5), v: m.smm_kg })), [{ key: "v", cls: "green", shape: "square" }]);
    const pbfSvg = buildPrintSvg(ascM.map(m => ({ label: m.recorded_date.slice(5), v: m.pbf_percent })), [{ key: "v", cls: "red", shape: "diamond" }]);
    const waistSvg = buildPrintSvg(ascM.map(m => ({ label: m.recorded_date.slice(5), v: m.waist_cm })), [{ key: "v", cls: "blue", shape: "circle" }]);

    const top4Charts = exSummaries.slice(0, 4).map(ex => {
      const pts = ex.list.slice(-12).map(r => ({ label: r.log_date.slice(5), w: r.weight, rm: Number(calc1RM(r.weight, r.reps).toFixed(1)) }));
      const svg = buildPrintSvg(pts, [{ key: "w", cls: "gold", shape: "circle" }, { key: "rm", cls: "green", shape: "square", dash: "4,3" }], 145);
      return `<div class="card"><div class="card-head"><span>${esc(ex.name)}</span><span class="mono small-tag">${ex.startW} ← ${ex.endW} kg | PR: ${ex.pr} kg | ${ex.pct >= 0 ? "+" : ""}${ex.pct.toFixed(1)}%</span></div>${svg}</div>`;
    }).join("");

    const activePlan = (plans || []).find(p => p.is_active) || (plans || [])[0] || null;
    const planHtml = activePlan
      ? `<div class="plan-grid">${activePlan.days.map(d => `<div class="plan-card"><div class="plan-day-title">${esc(d.title)}</div><ol class="plan-ex-list">${d.exercises.map(ex => `<li><b>${esc(ex.exercise_name)}</b> — <span class="mono">${ex.target_sets}×${esc(ex.target_reps)}</span>${ex.notes ? ` <span class="muted">(${esc(ex.notes)})</span>` : ""}</li>`).join("")}</ol></div>`).join("")}</div>`
      : `<div class="muted" style="font-size:11.5px;">برنامه تمرینی ساختاریافته‌ای برای این دوره ثبت نشده است.</div>`;

    const bmiInfo = bmiVal !== null ? bmiStatus(bmiVal) : ["—", ""];
    const whtrInfo = whtrVal !== null ? whtrStatus(whtrVal) : ["—", ""];
    const viscInfo = viscVal !== null ? visceralStatus(viscVal) : ["—", ""];
    const reportDate = todayShamsi || (latest ? latest.recorded_date : "—");
    const hasPage3 = (metrics && metrics.length > 0) || freezes.length > 0;

    return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>گزارش بادی آنالیز — ${esc(s.first_name)} ${esc(s.last_name)}</title>
<style>${sharedStyles(fontCss, brand.accent)}</style>
</head>
<body>
${toolbarHtml()}
<div class="page">
  <div class="hero">
    <div style="display:flex;align-items:center;gap:12px;">
      ${brandLogoHtml(brand, 40)}
      <div>
        <div class="hero-brand">${esc(brand.name)}</div>
        <div class="hero-sub">گزارش جامع بادی آنالیز، ترکیب بدنی و پیشرفت عملکرد ورزشی</div>
      </div>
    </div>
    <div class="hero-athlete">
      <div class="hero-name">${esc(s.first_name)} ${esc(s.last_name)} <span class="mono" style="font-size:12px;opacity:0.8;">(${esc(s.code)})</span></div>
      <div class="hero-meta">${s.gender === "female" ? "خانم" : "آقا"} | قد: ${hVal > 0 ? hVal + " cm" : "—"} | سن: ${ageVal > 0 ? ageVal + " سال" : "—"} | برنامه ${esc(s.program_type)} (دوره ${s.current_cycle}) | تاریخ صدور: ${esc(reportDate)}</div>
    </div>
  </div>

  <div class="sec-title"><span>شاخص‌های کلیدی ترکیب بدنی و عملکرد</span><span class="legend-inline">مقایسه آخرین ثبت نسبت به شروع دوره</span></div>
  <div class="grid-6">
    <div class="kpi"><div class="lbl">وزن فعلی</div><div class="val mono">${latest ? latest.weight_kg + " kg" : (s.base_weight_kg > 0 ? s.base_weight_kg + " kg" : "—")}</div><div class="sub">${hasCompare ? formatDelta(latest.weight_kg - first.weight_kg, "kg", true) : "خط مبنا"}</div></div>
    <div class="kpi"><div class="lbl">توده عضلانی اسکلتی (SMM)</div><div class="val mono">${latest ? latest.smm_kg + " kg" : "—"}</div><div class="sub">${hasCompare ? formatDelta(latest.smm_kg - first.smm_kg, "kg", false) : (smmPct !== null ? `${smmPct.toFixed(1)}% از وزن بدن` : "خط مبنا")}</div></div>
    <div class="kpi"><div class="lbl">درصد چربی بدن (PBF)</div><div class="val mono">${latest ? latest.pbf_percent + "%" : "—"}</div><div class="sub">${hasCompare ? formatDelta(latest.pbf_percent - first.pbf_percent, "%", true) : (fatMass !== null ? `توده چربی: ${fatMass.toFixed(1)} kg` : "خط مبنا")}</div></div>
    <div class="kpi"><div class="lbl">دور شکم</div><div class="val mono">${latest ? latest.waist_cm + " cm" : "—"}</div><div class="sub">${hasCompare ? formatDelta(latest.waist_cm - first.waist_cm, "cm", true) : "خط مبنا"}</div></div>
    <div class="kpi"><div class="lbl">چربی احشایی (Visceral)</div><div class="val mono">${latest ? latest.visceral_fat : "—"}</div><div class="sub">${hasCompare ? formatDelta(latest.visceral_fat - first.visceral_fat, "واحد", true) : esc(viscInfo[0])}</div></div>
    <div class="kpi"><div class="lbl">جلسات انجام‌شده / رشد قدرت</div><div class="val mono">${s.attended_sessions} جلسه ${avgStrengthGain !== null ? `| ${avgStrengthGain >= 0 ? "+" : ""}${avgStrengthGain.toFixed(1)}%` : ""}</div><div class="sub">${attendanceRate !== null ? `نرخ حضور: ${attendanceRate}%` : `باقی‌مانده دوره: ${s.remaining} جلسه`}</div></div>
  </div>

  <div class="sec-title"><span>ارزیابی محدوده‌های مرجع سلامت</span></div>
  <div class="grid-3">
    ${buildGauge("شاخص توده بدنی (BMI)", bmiVal, 15, 35, [{ from: 15, to: 18.5, cls: "low" }, { from: 18.5, to: 25, cls: "ok" }, { from: 25, to: 30, cls: "mid" }, { from: 30, to: 35, cls: "high" }], bmiInfo[0], bmiInfo[1])}
    ${buildGauge("نسبت دور کمر به قد (WHtR)", whtrVal, 0.35, 0.68, [{ from: 0.35, to: 0.43, cls: "low" }, { from: 0.43, to: 0.50, cls: "ok" }, { from: 0.50, to: 0.58, cls: "mid" }, { from: 0.58, to: 0.68, cls: "high" }], whtrInfo[0], whtrInfo[1])}
    ${buildGauge("سطح چربی احشایی", viscVal, 1, 20, [{ from: 1, to: 9, cls: "ok" }, { from: 9, to: 14, cls: "mid" }, { from: 14, to: 20, cls: "high" }], viscInfo[0], viscInfo[1])}
  </div>

  <div class="sec-title"><span>نمودار روند ترکیب بدنی</span></div>
  <div class="grid-2">
    <div class="card"><div class="card-head"><span>روند وزن بدن (kg)</span><span class="small-tag">خط ممتد • دایره</span></div>${weightSvg}</div>
    <div class="card"><div class="card-head"><span>روند توده عضلانی SMM (kg)</span><span class="small-tag">خط ممتد • مربع</span></div>${smmSvg}</div>
    <div class="card"><div class="card-head"><span>روند درصد چربی بدن (PBF %)</span><span class="small-tag">خط ممتد • لوزی</span></div>${pbfSvg}</div>
    <div class="card"><div class="card-head"><span>روند دور شکم (cm)</span><span class="small-tag">خط ممتد • دایره</span></div>${waistSvg}</div>
  </div>

  <div class="insight-box">
    <div style="font-weight:700;font-size:12px;color:var(--accent);margin-bottom:4px;">تحلیل تخصصی و جمع‌بندی وضعیت</div>
    <ul>
      ${insights.length ? insights.map(i => `<li>${i}</li>`).join("") : "<li>برای نمایش تحلیل روند، حداقل دو نوبت بادی آنالیز یا چند جلسه لاگ تمرین ثبت کنید.</li>"}
      ${s.medical_notes ? `<li><b>ملاحظات پزشکی / آسیب‌دیدگی ثبت‌شده:</b> ${esc(s.medical_notes)}</li>` : ""}
    </ul>
  </div>

  <div class="footer-sign"><span>${esc(brand.name)} — گزارش محرمانه ورزشکار</span><span>صفحه ۱</span></div>
</div>

<div class="page">
  <div class="sec-title" style="margin-top:0;"><span>پیشرفت قدرت و اضافه بار پیشرونده (Strength &amp; Volume)</span><span class="legend-inline">خط ممتد: وزنه | خط‌چین: 1RM تخمینی</span></div>
  <div class="grid-4">
    <div class="kpi"><div class="lbl">رکوردهای تمرینی ثبت‌شده</div><div class="val mono">${(workouts || []).length}</div><div class="sub">${exSummaries.length} حرکت متمایز</div></div>
    <div class="kpi"><div class="lbl">حجم کل جابه‌جاشده</div><div class="val mono">${totalVolume >= 1000 ? (totalVolume / 1000).toFixed(1) + " تن" : totalVolume.toFixed(0) + " kg"}</div><div class="sub">مجموع ست × تکرار × وزنه</div></div>
    <div class="kpi"><div class="lbl">میانگین رشد قدرت (1RM)</div><div class="val mono">${avgStrengthGain !== null ? `${avgStrengthGain >= 0 ? "+" : ""}${avgStrengthGain.toFixed(1)}%` : "—"}</div><div class="sub">بر اساس فرمول Epley</div></div>
    <div class="kpi"><div class="lbl">بیشترین پیشرفت حرکت</div><div class="val" style="font-size:13px;">${topEx ? esc(topEx.name) : "—"}</div><div class="sub mono">${topEx ? `${topEx.pct >= 0 ? "+" : ""}${topEx.pct.toFixed(1)}% (PR: ${topEx.pr} kg)` : "—"}</div></div>
  </div>

  ${top4Charts ? `<div class="grid-2">${top4Charts}</div>` : `<div class="card" style="text-align:center;color:var(--muted);padding:20px;margin-bottom:12px;">هنوز رکورد تمرینی برای رسم نمودار حرکات ثبت نشده است.</div>`}

  <div class="sec-title"><span>جدول رکوردهای شخصی (PR) و تغییرات قدرت</span></div>
  <table>
    <thead><tr><th>نام حرکت</th><th>تعداد اجرا</th><th>وزنه شروع</th><th>آخرین وزنه</th><th>رکورد شخصی (PR)</th><th>1RM شروع ← فعلی</th><th>تغییر قدرت</th></tr></thead>
    <tbody>
      ${exSummaries.length ? exSummaries.slice(0, 14).map(r => `<tr><td><b>${esc(r.name)}</b></td><td class="mono">${r.count}</td><td class="mono">${r.startW} kg</td><td class="mono">${r.endW} kg</td><td class="mono"><b>${r.pr} kg</b></td><td class="mono">${r.f1.toFixed(1)} ← ${r.l1.toFixed(1)} kg</td><td class="mono ${r.pct >= 0 ? "delta-good" : "delta-warn"}">${r.pct > 0 ? "+" : ""}${r.pct.toFixed(1)}%</td></tr>`).join("") : "<tr><td colspan='7' style='text-align:center;color:var(--muted);'>رکورد تمرینی ثبت نشده است.</td></tr>"}
    </tbody>
  </table>

  <div class="sec-title"><span>برنامه تمرینی فعال ${activePlan ? `— ${esc(activePlan.title)}` : ""}</span>${activePlan && activePlan.notes ? `<span class="legend-inline">هدف مربی: ${esc(activePlan.notes)}</span>` : ""}</div>
  ${planHtml}
  <div class="footer-sign"><span>ورزشکار: ${esc(s.first_name)} ${esc(s.last_name)} (${esc(s.code)})</span><span>صفحه ۲</span></div>
</div>

${hasPage3 ? `
<div class="page">
  <div class="sec-title" style="margin-top:0;"><span>دیتا تیبل کامل تاریخچه بادی آنالیز</span></div>
  <table>
    <thead><tr><th>تاریخ</th><th>وزن (kg)</th><th>عضله SMM</th><th>توده چربی</th><th>درصد چربی</th><th>احشایی</th><th>دور شکم</th><th>BMI</th><th>WHtR</th></tr></thead>
    <tbody>
      ${metrics && metrics.length ? metrics.map(m => {
        const b = m.height_cm > 0 ? (m.weight_kg / Math.pow(m.height_cm / 100, 2)).toFixed(1) : "—";
        const w = m.height_cm > 0 && m.waist_cm > 0 ? (m.waist_cm / m.height_cm).toFixed(2) : "—";
        const fm = m.weight_kg > 0 && m.pbf_percent > 0 ? ((m.weight_kg * m.pbf_percent) / 100).toFixed(1) + " kg" : "—";
        return `<tr><td class="mono"><b>${esc(m.recorded_date)}</b></td><td class="mono">${m.weight_kg}</td><td class="mono">${m.smm_kg}</td><td class="mono">${fm}</td><td class="mono">${m.pbf_percent}%</td><td class="mono">${m.visceral_fat}</td><td class="mono">${m.waist_cm} cm</td><td class="mono">${b}</td><td class="mono">${w}</td></tr>`;
      }).join("") : "<tr><td colspan='9' style='text-align:center;color:var(--muted);'>رکورد بادی آنالیزی ثبت نشده است.</td></tr>"}
    </tbody>
  </table>
  <div class="sec-title"><span>وضعیت حضور، دوره جاری و سوابق فریز</span></div>
  <div class="grid-4">
    <div class="kpi"><div class="lbl">دوره فعلی</div><div class="val mono">دوره ${s.current_cycle}</div><div class="sub">${s.cycle_sessions} جلسه در هر دوره</div></div>
    <div class="kpi"><div class="lbl">جلسات انجام‌شده</div><div class="val mono">${completedTotal}</div><div class="sub">حاضر ثبت‌شده: ${presentCnt}</div></div>
    <div class="kpi"><div class="lbl">غیبت / لغو</div><div class="val mono">${absentCnt} / ${cancelledCnt}</div><div class="sub">باقی‌مانده دوره: ${s.remaining}</div></div>
    <div class="kpi"><div class="lbl">تعداد فریز ثبت‌شده</div><div class="val mono">${freezes.length}</div><div class="sub">الگو: ${esc(s.pattern)} (${esc(s.default_time)})</div></div>
  </div>
  ${freezes.length ? `<table><thead><tr><th>شروع فریز</th><th>شروع مجدد</th><th>مدت فریز</th><th>جلسات منتقل‌شده</th><th>دلیل</th></tr></thead><tbody>${freezes.map(f => `<tr><td class="mono">${esc(f.start_date_shamsi)}</td><td class="mono">${esc(f.end_date_shamsi)}</td><td class="mono">${f.freeze_days} روز</td><td class="mono">${f.shifted_sessions} جلسه</td><td>${esc(f.reason || "—")}</td></tr>`).join("")}</tbody></table>` : ""}
  <div class="card" style="margin-top:10px;min-height:110px;">
    <div class="card-head"><span>یادداشت و هدف‌گذاری مربی برای دوره بعدی</span></div>
    <div style="font-size:11px;color:var(--muted);line-height:2.1;">
      ${activePlan && activePlan.notes ? `<div style="color:var(--ink);font-weight:700;margin-bottom:6px;">${esc(activePlan.notes)}</div>` : ""}
      <div>........................................................................................................................................................................</div>
      <div>........................................................................................................................................................................</div>
    </div>
  </div>
  <div class="footer-sign"><span>تنظیم‌شده توسط سامانه ${esc(brand.name)}</span><span>مهر و امضای مربی: ______________________</span><span>صفحه ۳</span></div>
</div>` : ""}
${modeScript()}
</body>
</html>`;
  };

  // ==================== ۲. گزارش خلاصه و برنامه جلسات تمرینی (A4) ====================
  window.buildArmanScheduleReport = async function ({ student, schedule, todayShamsi }) {
    const brand = getBrand();
    const fontCss = await loadEmbeddedFontCss();
    const s = student;
    const allSess = (schedule && schedule.sessions) || [];
    const freezes = (schedule && schedule.freezes) || [];
    const curCycleSess = allSess.filter(x => x.cycle_num === s.current_cycle);
    const prevSess = allSess.filter(x => x.cycle_num !== s.current_cycle);

    const presentCnt = curCycleSess.filter(x => x.attendance === "حاضر").length;
    const absentCnt = curCycleSess.filter(x => x.attendance === "غایب").length;
    const cancelledCnt = curCycleSess.filter(x => x.attendance === "لغو").length;
    const upcomingCnt = curCycleSess.filter(x => x.attendance !== "لغو" && !x.is_past).length;

    const tagFor = att => att === "حاضر" ? `<span class="tag tag-ok">حاضر</span>` : att === "غایب" ? `<span class="tag tag-warn">غایب</span>` : `<span class="tag tag-muted">${esc(att)}</span>`;
    const rowsHtml = list => list.length
      ? list.map(x => `<tr><td class="mono">دوره ${x.cycle_num}</td><td class="mono">#${x.session_num}</td><td class="mono"><b>${esc(x.date_shamsi)}</b></td><td>${esc(x.weekday)}</td><td class="mono">${esc(x.time_slot)}</td><td class="mono">شیفت ${x.shift}</td><td>${tagFor(x.attendance)}</td></tr>`).join("")
      : `<tr><td colspan="7" style="text-align:center;color:var(--muted);">جلسه‌ای ثبت نشده است.</td></tr>`;

    return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>برنامه و خلاصه جلسات — ${esc(s.first_name)} ${esc(s.last_name)}</title>
<style>${sharedStyles(fontCss, brand.accent)}</style>
</head>
<body>
${toolbarHtml()}
<div class="page">
  <div class="hero">
    <div style="display:flex;align-items:center;gap:12px;">
      ${brandLogoHtml(brand, 40)}
      <div>
        <div class="hero-brand">${esc(brand.name)}</div>
        <div class="hero-sub">برنامه زمان‌بندی و خلاصه جلسات تمرینی ورزشکار</div>
      </div>
    </div>
    <div class="hero-athlete">
      <div class="hero-name">${esc(s.first_name)} ${esc(s.last_name)} <span class="mono" style="font-size:12px;opacity:0.8;">(${esc(s.code)})</span></div>
      <div class="hero-meta">${s.gender === "female" ? "خانم" : "آقا"} | تماس: ${esc(s.phone || "—")} | برنامه ${esc(s.program_type)} | تاریخ صدور: ${esc(todayShamsi || "—")}</div>
    </div>
  </div>

  <div class="grid-4">
    <div class="kpi"><div class="lbl">دوره فعلی</div><div class="val mono">دوره ${s.current_cycle}</div><div class="sub">${s.cycle_sessions} جلسه در هر دوره</div></div>
    <div class="kpi"><div class="lbl">الگو و ساعت ثابت</div><div class="val mono">${esc(s.pattern)} • ${esc(s.default_time)}</div><div class="sub">${s.include_holidays ? "ثبت در تعطیلات: مجاز" : "تعطیلات رسمی: غیرفعال"}</div></div>
    <div class="kpi"><div class="lbl">جلسات باقی‌مانده دوره</div><div class="val mono">${upcomingCnt} جلسه</div><div class="sub">حاضر: ${presentCnt} | غایب: ${absentCnt} | لغو: ${cancelledCnt}</div></div>
    <div class="kpi"><div class="lbl">کل جلسات انجام‌شده</div><div class="val mono">${s.attended_sessions} جلسه</div><div class="sub">فریز ثبت‌شده: ${freezes.length} مورد</div></div>
  </div>

  <div class="sec-title"><span>جدول جلسات دوره جاری (دوره ${s.current_cycle})</span><span class="legend-inline">${curCycleSess.length} جلسه ثبت‌شده</span></div>
  <table><thead><tr><th>دوره</th><th>شماره</th><th>تاریخ شمسی</th><th>روز هفته</th><th>ساعت</th><th>شیفت</th><th>وضعیت حضور</th></tr></thead><tbody>${rowsHtml(curCycleSess)}</tbody></table>

  ${freezes.length ? `<div class="sec-title"><span>سوابق فریز (معلق‌سازی دوره)</span></div><table><thead><tr><th>شروع فریز</th><th>شروع مجدد</th><th>مدت</th><th>جلسات منتقل‌شده</th><th>دلیل</th><th>تاریخ ثبت</th></tr></thead><tbody>${freezes.map(f => `<tr><td class="mono">${esc(f.start_date_shamsi)}</td><td class="mono">${esc(f.end_date_shamsi)}</td><td class="mono">${f.freeze_days} روز</td><td class="mono">${f.shifted_sessions} جلسه</td><td>${esc(f.reason || "—")}</td><td class="mono">${esc(f.created_at)}</td></tr>`).join("")}</tbody></table>` : ""}
  ${prevSess.length ? `<div class="sec-title"><span>خلاصه جلسات دوره‌های قبلی (۱۰ جلسه آخر)</span></div><table><thead><tr><th>دوره</th><th>شماره</th><th>تاریخ شمسی</th><th>روز هفته</th><th>ساعت</th><th>شیفت</th><th>وضعیت حضور</th></tr></thead><tbody>${rowsHtml(prevSess.slice(0, 10))}</tbody></table>` : ""}

  <div class="footer-sign"><span>${esc(brand.name)}</span><span>مهر و امضای باشگاه: ______________________</span></div>
</div>
${modeScript()}
</body>
</html>`;
  };

  // ==================== ۳. گزارش مدیریتی و ظرفیت باشگاه (A4) ====================
  window.buildArmanManagementReport = function (data, options = {}) {
    const brand = getBrand();
    const isBW = options.theme === "bw";
    const hideNames = !!options.hideNames;
    const incKpi = options.includeKpi !== false;
    const incCap = options.includeCapacity !== false;
    const incSt = options.includeStudents !== false;
    const weekTitle = options.weekOffset === 1 ? "هفته آینده" : "هفته جاری";
    const maxCap = Number(data.max_capacity || 2);
    const freeSlotsTotal = Math.max(0, (data.total_capacity_slots || 0) - (data.used_capacity_slots || 0));

    const kpiHtml = incKpi ? `
      <section class="sec">
        <div class="sec-title">۱. خلاصه وضعیت و شاخص‌های کلیدی باشگاه</div>
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-lbl">شاگردان فعال</div><div class="kpi-val">${data.total_active} نفر</div><div class="kpi-sub">آقا: ${data.male_count} | خانم: ${data.female_count}</div></div>
          <div class="kpi-card"><div class="kpi-lbl">تفکیک نوع برنامه</div><div class="kpi-val">${data.private_count} خصوصی</div><div class="kpi-sub">سایر برنامه‌ها: ${data.public_count} نفر</div></div>
          <div class="kpi-card"><div class="kpi-lbl">پرشدگی ظرفیت (${weekTitle})</div><div class="kpi-val">${data.occupancy_percent}%</div><div class="kpi-sub">پر: ${data.used_capacity_slots} | خالی: ${freeSlotsTotal} از ${data.total_capacity_slots}</div></div>
          <div class="kpi-card"><div class="kpi-lbl">وضعیت تمدیدها</div><div class="kpi-val">${data.overdue_count + data.renewing_week_count} مورد</div><div class="kpi-sub">عقب‌افتاده: ${data.overdue_count} | این هفته: ${data.renewing_week_count} | ۲ جلسه آخر: ${data.last_two_count}</div></div>
        </div>
        <div class="summary-strip">
          <span>کل جلسات تمرینی: <b>${data.week_sessions_count} جلسه</b></span>
          <span>جلسات آموزش / ارزیابی: <b>${data.week_edu_count} جلسه</b></span>
          <span>بازه گزارش: <b>${esc(data.week_range)}</b></span>
        </div>
      </section>` : "";

    let capacityHtml = "";
    if (incCap) {
      const dayHeaders = (data.days || []).map(d => `<th class="${d.holiday ? "th-hol" : ""}"><div class="day-name">${esc(d.weekday)}</div><div class="day-date">${esc(d.date_shamsi)}</div>${d.holiday ? `<div class="hol-tag">تعطیل: ${esc(d.holiday)}</div>` : ""}</th>`).join("");
      const slotRows = (data.slots || []).map(slot => {
        const tds = (data.days || []).map(d => {
          const cell = (d.slots && d.slots[slot]) || { used: 0, free: maxCap, labels: [] };
          if (d.holiday && cell.used === 0) return `<td class="cell-hol"><div class="cap-badge badge-hol">تعطیل</div></td>`;
          let cls = "cell-free", badgeCls = "badge-free", statusTxt = `${cell.free} جای خالی`;
          if (cell.free <= 0) { cls = "cell-full"; badgeCls = "badge-full"; statusTxt = `تکمیل (${maxCap}/${maxCap})`; }
          else if (cell.used > 0) { cls = "cell-part"; badgeCls = "badge-part"; }
          const namesHtml = !hideNames && cell.labels && cell.labels.length ? `<div class="cell-names">${cell.labels.map(l => `<div>• ${esc(l)}</div>`).join("")}</div>` : "";
          return `<td class="${cls}"><div class="cap-badge ${badgeCls}">${statusTxt}</div>${namesHtml}</td>`;
        }).join("");
        return `<tr><td class="slot-col">${esc(slot)}</td>${tds}</tr>`;
      }).join("");
      capacityHtml = `<section class="sec"><div class="sec-title"><span>۲. نقشه ظرفیت و سانس‌های خالی/پر (${weekTitle} — ${esc(data.week_range)})</span><span class="legend"><span class="lg lg-free">آزاد</span><span class="lg lg-part">نیمه‌پر</span><span class="lg lg-full">تکمیل</span></span></div><table class="cap-table"><thead><tr><th class="slot-col">ساعت</th>${dayHeaders}</tr></thead><tbody>${slotRows}</tbody></table></section>`;
    }

    let studentsHtml = "";
    if (incSt) {
      const stRows = (data.students || []).length
        ? data.students.map((s, idx) => {
            const stCls = s.status_tag === "عقب‌افتاده" ? "st-overdue" : s.status_tag === "تمدید این هفته" ? "st-week" : s.status_tag === "۲ جلسه آخر" ? "st-last" : "st-ok";
            return `<tr><td class="mono tc">${idx + 1}</td><td class="mono tc">${esc(s.code)}</td><td><b>${esc(s.full_name)}</b></td><td class="tc">${s.gender === "female" ? "خانم" : "آقا"}</td><td class="tc">${esc(s.program_type)}</td><td class="tc">${esc(s.pattern)} — <span class="mono">${esc(s.default_time)}</span></td><td class="mono tc">دوره ${s.current_cycle} (${s.attended_in_cycle}/${s.cycle_sessions})</td><td class="mono tc"><b>${s.remaining}</b></td><td class="mono tc">${esc(s.last_session_shamsi)}</td><td class="tc"><span class="st-pill ${stCls}">${esc(s.status_tag)}</span></td></tr>`;
          }).join("")
        : `<tr><td colspan="10" class="tc" style="padding:14px;">شاگرد فعالی ثبت نشده است.</td></tr>`;
      studentsHtml = `<section class="sec ${incKpi && incCap ? "page-break-before" : ""}"><div class="sec-title">۳. لیست شاگردان فعال، جلسات باقی‌مانده و تاریخ تمدید</div><table class="st-table"><thead><tr><th>#</th><th>کد</th><th>نام و نام خانوادگی</th><th>جنسیت</th><th>برنامه</th><th>الگو و ساعت</th><th>دوره</th><th>مانده</th><th>آخرین جلسه</th><th>وضعیت</th></tr></thead><tbody>${stRows}</tbody></table></section>`;
    }

    return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>گزارش مدیریتی ${esc(brand.name)} — ${esc(data.week_range)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "YekanBakh", "Vazirmatn", Tahoma, sans-serif; background: #eef0f4; color: #181c24; font-size: 11px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar { position: sticky; top: 0; z-index: 100; background: #161922; color: #f3f4f6; padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; }
  .tbtn { border: none; border-radius: 8px; padding: 7px 14px; font-family: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
  .tbtn-primary { background: ${brand.accent}; color: #14171f; } .tbtn-ghost { background: rgba(255,255,255,0.12); color: #fff; }
  .sheet { width: 210mm; min-height: 297mm; margin: 14px auto 26px; background: #fff; padding: 10mm 11mm; box-shadow: 0 6px 26px rgba(0,0,0,0.12); border-radius: 6px; }
  .header { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-radius: 10px; background: #151922; color: #f8f9fb; margin-bottom: 14px; border-bottom: 3px solid ${brand.accent}; }
  .brand-title { font-size: 17px; font-weight: 800; color: ${brand.accent}; } .brand-sub { font-size: 11px; color: #c7cdd8; margin-top: 2px; }
  .header-meta { text-align: left; font-size: 10.5px; color: #d7dce6; line-height: 1.7; }
  .sec { margin-bottom: 14px; }
  .sec-title { font-size: 12.5px; font-weight: 800; color: #151922; border-right: 4px solid ${brand.accent}; padding-right: 8px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; }
  .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .kpi-card { border: 1px solid #e2e6ee; border-radius: 8px; padding: 9px 10px; background: #fafbfc; }
  .kpi-lbl { font-size: 10px; color: #5c6575; font-weight: 700; } .kpi-val { font-size: 16px; font-weight: 800; margin: 3px 0; } .kpi-sub { font-size: 9.5px; color: #647082; }
  .summary-strip { margin-top: 8px; padding: 6px 12px; border-radius: 7px; background: #f5f2eb; border: 1px solid #e5d8bf; display: flex; justify-content: space-between; font-size: 10.5px; }
  .legend { display: flex; gap: 6px; font-size: 9.5px; } .lg { padding: 2px 7px; border-radius: 99px; }
  .lg-free { background: #e6f6ee; color: #166534; } .lg-part { background: #fef5e5; color: #92400e; } .lg-full { background: #fdecec; color: #991b1b; }
  table { width: 100%; border-collapse: collapse; }
  .cap-table th, .cap-table td, .st-table th, .st-table td { border: 1px solid #d9dfe8; padding: 4px 5px; font-size: 9.5px; }
  .cap-table th, .st-table th { background: #1d222e; color: #fff; font-weight: 700; }
  .cap-table th.th-hol { background: #5a2222; } .slot-col { width: 48px; font-weight: 800; background: #f3f5f8; text-align: center; }
  .cell-free { background: #f2fbf6; text-align: center; } .cell-part { background: #fffbf2; text-align: center; } .cell-full { background: #fff5f5; text-align: center; } .cell-hol { background: #f4f4f6; text-align: center; }
  .cap-badge, .st-pill { display: inline-block; font-size: 9px; font-weight: 700; padding: 1px 6px; border-radius: 4px; }
  .badge-free, .st-ok { background: #d9f3e4; color: #14532d; } .badge-part, .st-week { background: #fdecc8; color: #854d0e; } .badge-full, .st-overdue { background: #fbd5d5; color: #991b1b; } .st-last { background: #e0f2fe; color: #075985; } .badge-hol { background: #e5e7eb; color: #4b5563; }
  .cell-names { font-size: 8.5px; text-align: right; margin-top: 2px; }
  .mono { font-family: Tahoma, sans-serif; direction: ltr; unicode-bidi: embed; } .tc { text-align: center; }
  .footer { margin-top: 12px; padding-top: 8px; border-top: 1px dashed #cbd2dd; display: flex; justify-content: space-between; font-size: 9.5px; color: #6b7280; }
  .page-break-before { page-break-before: always; }
  body.bw-mode .header { background: #fff; color: #000; border: 2px solid #000; }
  body.bw-mode .brand-title, body.bw-mode .brand-sub, body.bw-mode .header-meta { color: #000; }
  body.bw-mode .sec-title { border-right-color: #000; }
  body.bw-mode .cap-table th, body.bw-mode .st-table th { background: #eaeaea; color: #000; }
  @media print { body { background: #fff; } .toolbar { display: none !important; } .sheet { width: auto; min-height: auto; margin: 0; padding: 0; box-shadow: none; } }
</style>
</head>
<body class="${isBW ? "bw-mode" : ""}">
  <div class="toolbar">
    <div><b>گزارش مدیریتی ${esc(brand.name)}</b></div>
    <div style="display:flex;gap:8px;">
      <button class="tbtn tbtn-ghost" onclick="document.body.classList.toggle('bw-mode')">رنگی / سیاه‌وسفید</button>
      <button class="tbtn tbtn-primary" onclick="window.print()">چاپ / ذخیره PDF</button>
    </div>
  </div>
  <div class="sheet">
    <div class="header">
      <div style="display:flex;align-items:center;gap:12px;">
        ${brandLogoHtml(brand, 38)}
        <div>
          <div class="brand-title">${esc(brand.name)} — گزارش مدیریتی و ظرفیت</div>
          <div class="brand-sub">${esc(brand.tagline)}</div>
        </div>
      </div>
      <div class="header-meta"><div>بازه: <b>${esc(data.week_range)}</b></div><div>صدور: <span class="mono">${esc(data.generated_at_shamsi)}</span></div></div>
    </div>
    ${kpiHtml}${capacityHtml}${studentsHtml}
    <div class="footer"><span>سامانه مدیریت ${esc(brand.name)}</span><span>تولیدشده در ${esc(data.generated_at_shamsi)}</span></div>
  </div>
</body>
</html>`;
  };

  // ==================== ۴. گزارش مالی، شهریه و بدهکاران (A4) ====================
  window.buildArmanFinanceReport = function (data, options = {}) {
    const brand = getBrand();
    const fmt = n => Number(n || 0).toLocaleString("en-US");
    const incExp = !!options.includeExpenses;
    const periodLabel = options.monthPrefix ? `فیلتر بازه: ${esc(options.monthPrefix)}` : "کل دوره ثبت‌شده";

    const debtorsRows = (data.debtors || []).length
      ? data.debtors.map((d, i) => `<tr><td class="mono tc">${i + 1}</td><td class="mono tc">${esc(d.student_code)}</td><td><b>${esc(d.student_name)}</b></td><td class="mono tc">دوره ${d.cycle_num}</td><td class="mono tc">${fmt(d.total_amount)}</td><td class="mono tc">${fmt(d.paid_amount)}</td><td class="mono tc" style="color:#991b1b;font-weight:800;">${fmt(d.remaining_amount)}</td><td class="mono tc">${esc(d.due_date || "—")}</td></tr>`).join("")
      : `<tr><td colspan="8" class="tc" style="padding:12px;">هیچ بدهکار فعالی ثبت نشده است.</td></tr>`;

    const paymentRows = (data.payments || []).length
      ? data.payments.map((p, i) => `<tr><td class="mono tc">${i + 1}</td><td class="mono tc">${esc(p.paid_date)}</td><td><b>${esc(p.student_name)}</b> <span class="mono" style="font-size:9px;color:#555;">(${esc(p.student_code)})</span></td><td class="mono tc">دوره ${p.cycle_num}</td><td class="mono tc">${fmt(p.total_amount)}</td><td class="mono tc">${fmt(p.discount_amount)}</td><td class="mono tc" style="color:#166534;font-weight:700;">${fmt(p.paid_amount)}</td><td class="mono tc">${fmt(p.remaining_amount)}</td><td class="tc">${esc(p.payment_method)}</td></tr>`).join("")
      : `<tr><td colspan="9" class="tc" style="padding:12px;">تراکنش شهریه‌ای ثبت نشده است.</td></tr>`;

    const expensesSection = incExp ? `
      <section class="sec">
        <div class="sec-title">۴. ریز هزینه‌های جاری باشگاه</div>
        <table class="fin-table">
          <thead><tr><th>#</th><th>تاریخ</th><th>عنوان هزینه</th><th>دسته‌بندی</th><th>مبلغ (تومان)</th><th>روش پرداخت</th></tr></thead>
          <tbody>${(data.expenses || []).length ? data.expenses.map((e, i) => `<tr><td class="mono tc">${i + 1}</td><td class="mono tc">${esc(e.expense_date)}</td><td><b>${esc(e.title)}</b></td><td class="tc">${esc(e.category)}</td><td class="mono tc" style="font-weight:700;">${fmt(e.amount)}</td><td class="tc">${esc(e.payment_method)}</td></tr>`).join("") : `<tr><td colspan="6" class="tc" style="padding:12px;">هزینه‌ای ثبت نشده است.</td></tr>`}</tbody>
        </table>
      </section>` : "";

    return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8" />
<title>گزارش مالی ${esc(brand.name)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "YekanBakh", "Vazirmatn", Tahoma, sans-serif; background: #eef0f4; color: #181c24; font-size: 11px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar { position: sticky; top: 0; z-index: 100; background: #161922; color: #f3f4f6; padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; }
  .tbtn { border: none; border-radius: 8px; padding: 7px 14px; font-family: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
  .tbtn-primary { background: ${brand.accent}; color: #14171f; } .tbtn-ghost { background: rgba(255,255,255,0.12); color: #fff; }
  .sheet { width: 210mm; min-height: 297mm; margin: 14px auto 26px; background: #fff; padding: 10mm 11mm; box-shadow: 0 6px 26px rgba(0,0,0,0.12); border-radius: 6px; }
  .header { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-radius: 10px; background: #151922; color: #f8f9fb; margin-bottom: 14px; border-bottom: 3px solid ${brand.accent}; }
  .brand-title { font-size: 17px; font-weight: 800; color: ${brand.accent}; } .brand-sub { font-size: 11px; color: #c7cdd8; margin-top: 2px; }
  .header-meta { text-align: left; font-size: 10.5px; color: #d7dce6; }
  .sec { margin-bottom: 14px; }
  .sec-title { font-size: 12.5px; font-weight: 800; border-right: 4px solid ${brand.accent}; padding-right: 8px; margin-bottom: 8px; }
  .kpi-grid { display: grid; gap: 8px; grid-template-columns: repeat(${incExp ? 4 : 2}, 1fr); }
  .kpi-card { border: 1px solid #e2e6ee; border-radius: 8px; padding: 9px 10px; background: #fafbfc; }
  .kpi-lbl { font-size: 10px; color: #5c6575; font-weight: 700; } .kpi-val { font-size: 15px; font-weight: 800; margin: 3px 0; } .kpi-sub { font-size: 9.5px; color: #647082; }
  .summary-strip { margin-top: 8px; padding: 6px 12px; border-radius: 7px; background: #f5f2eb; border: 1px solid #e5d8bf; display: flex; justify-content: space-between; font-size: 10.5px; }
  table { width: 100%; border-collapse: collapse; }
  .fin-table th, .fin-table td { border: 1px solid #d9dfe8; padding: 5px 6px; font-size: 10px; }
  .fin-table th { background: #1d222e; color: #fff; font-weight: 700; }
  .mono { font-family: Tahoma, sans-serif; direction: ltr; unicode-bidi: embed; } .tc { text-align: center; }
  .footer { margin-top: 14px; padding-top: 8px; border-top: 1px dashed #cbd2dd; display: flex; justify-content: space-between; font-size: 9.5px; color: #6b7280; }
  body.bw-mode .header { background: #fff; color: #000; border: 2px solid #000; }
  body.bw-mode .brand-title, body.bw-mode .brand-sub, body.bw-mode .header-meta { color: #000; }
  body.bw-mode .fin-table th { background: #eaeaea; color: #000; }
  @media print { body { background: #fff; } .toolbar { display: none !important; } .sheet { width: auto; min-height: auto; margin: 0; padding: 0; box-shadow: none; } }
</style>
</head>
<body>
  <div class="toolbar">
    <div><b>گزارش مالی ${esc(brand.name)}</b></div>
    <div style="display:flex;gap:8px;">
      <button class="tbtn tbtn-ghost" onclick="document.body.classList.toggle('bw-mode')">رنگی / سیاه‌وسفید</button>
      <button class="tbtn tbtn-primary" onclick="window.print()">چاپ / ذخیره PDF</button>
    </div>
  </div>
  <div class="sheet">
    <div class="header">
      <div style="display:flex;align-items:center;gap:12px;">
        ${brandLogoHtml(brand, 38)}
        <div>
          <div class="brand-title">${esc(brand.name)} — صورت‌حساب و گزارش مالی</div>
          <div class="brand-sub">خلاصه دریافتی شهریه‌ها، بدهکاران${incExp ? " و هزینه‌ها" : ""}</div>
        </div>
      </div>
      <div class="header-meta"><div>${periodLabel}</div><div>واحد: <b>تومان</b></div></div>
    </div>
    <section class="sec">
      <div class="sec-title">۱. خلاصه وضعیت مالی</div>
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-lbl">کل دریافتی شهریه‌ها</div><div class="kpi-val mono">${fmt(data.total_income)}</div><div class="kpi-sub">${(data.payments || []).length} تراکنش</div></div>
        <div class="kpi-card"><div class="kpi-lbl">مانده بدهی شاگردان</div><div class="kpi-val mono" style="color:#991b1b;">${fmt(data.total_debt)}</div><div class="kpi-sub">${data.debtors_count || 0} بدهکار فعال</div></div>
        ${incExp ? `<div class="kpi-card"><div class="kpi-lbl">جمع هزینه‌ها</div><div class="kpi-val mono">${fmt(data.total_expenses)}</div><div class="kpi-sub">${(data.expenses || []).length} ردیف</div></div><div class="kpi-card"><div class="kpi-lbl">سود خالص</div><div class="kpi-val mono" style="color:${(data.net_profit || 0) >= 0 ? "#166534" : "#991b1b"};">${fmt(data.net_profit)}</div><div class="kpi-sub">دریافتی منهای هزینه‌ها</div></div>` : ""}
      </div>
      <div class="summary-strip">
        <span>کارت‌خوان: <b class="mono">${fmt(data.pos_total)}</b></span>
        <span>کارت‌به‌کارت: <b class="mono">${fmt(data.card_transfer_total)}</b></span>
        <span>نقدی: <b class="mono">${fmt(data.cash_total)}</b> تومان</span>
      </div>
    </section>
    <section class="sec"><div class="sec-title">۲. لیست بدهکاران فعال</div><table class="fin-table"><thead><tr><th>#</th><th>کد</th><th>نام و نام خانوادگی</th><th>دوره</th><th>کل شهریه</th><th>پرداختی</th><th>مانده بدهی</th><th>سررسید</th></tr></thead><tbody>${debtorsRows}</tbody></table></section>
    <section class="sec"><div class="sec-title">۳. تاریخچه دریافتی‌های شهریه</div><table class="fin-table"><thead><tr><th>#</th><th>تاریخ</th><th>شاگرد</th><th>دوره</th><th>کل</th><th>تخفیف</th><th>پرداختی</th><th>مانده</th><th>روش</th></tr></thead><tbody>${paymentRows}</tbody></table></section>
    ${expensesSection}
    <div class="footer"><span>سامانه مدیریت ${esc(brand.name)}</span><span>گزارش مالی خودکار — قابل چاپ A4</span></div>
  </div>
</body>
</html>`;
  };
})();