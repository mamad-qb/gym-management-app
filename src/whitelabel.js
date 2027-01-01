// whitelabel.js — 2-Step White-Label Wizard (Branding + Studio Schedule/Capacity/Modules), Auto Logo & Onboarding
(function () {
  const STORAGE_KEY = 'gym_whitelabel_config_v2';
  const ONBOARD_KEY = 'gym_onboarding_done_v1';

  const PRESETS = [
    { id: 'dark-gold',   name: 'تیره لوکس (طلایی)',     mode: 'dark',  bg: '#090A0D', surface: '#13161E', accent: '#CFA86E' },
    { id: 'dark-energy', name: 'تیره پرانرژی (نارنجی)', mode: 'dark',  bg: '#0B0D11', surface: '#151922', accent: '#F97316' },
    { id: 'dark-neon',   name: 'تیره مدرن (زمردی)',     mode: 'dark',  bg: '#070E0D', surface: '#101C1A', accent: '#10B981' },
    { id: 'light-min',   name: 'روشن مینیمال (آبی)',    mode: 'light', bg: '#F4F6F9', surface: '#FFFFFF', accent: '#2563EB' },
    { id: 'light-rose',  name: 'روشن شیک (صورتی/رز)',   mode: 'light', bg: '#FAF6F8', surface: '#FFFFFF', accent: '#E11D48' }
  ];

  const DEFAULT_CONFIG = {
    configured: false,
    gymName: 'Private Fitness Studio',
    tagline: 'Personal Training & Analytics',
    logoDataUrl: '',
    lang: 'fa',
    themeId: 'dark-gold',
    colors: { bg: '#090A0D', surface: '#13161E', accent: '#CFA86E' }
  };

  const DEFAULT_STUDIO = {
    slots: ['08:00', '09:30', '11:00', '12:30', '14:00', '15:30', '17:00', '18:30', '20:00'],
    max_capacity: 2,
    program_types: ['خصوصی', 'نیمه‌خصوصی', 'عمومی'],
    enable_calendar: true,
    enable_workouts: true,
    enable_body: true,
    enable_finance: false,
    enable_expenses: false
  };

  const tauriInvoke = (cmd, args) => window.__TAURI__?.core?.invoke(cmd, args);

  function hexToRgb(hex) {
    const h = (hex || '#CFA86E').replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const n = parseInt(full, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function isLightColor(hex) {
    const { r, g, b } = hexToRgb(hex);
    return (r * 299 + g * 587 + b * 114) / 1000 > 145;
  }

  function lighten(hex, amt) {
    const { r, g, b } = hexToRgb(hex);
    const f = v => Math.min(255, Math.max(0, Math.round(v + amt)));
    return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
  }

  function getInitials(name) {
    const clean = (name || 'GYM').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function generateAutoLogo(gymName, bgColor, accentColor) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bgColor || '#111319';
    ctx.beginPath(); ctx.roundRect(8, 8, 240, 240, 48); ctx.fill();
    ctx.strokeStyle = accentColor || '#CFA86E'; ctx.lineWidth = 8; ctx.stroke();

    ctx.fillStyle = accentColor || '#CFA86E';
    ctx.beginPath();
    ctx.roundRect(78, 56, 100, 12, 6);
    ctx.roundRect(62, 42, 16, 40, 5);
    ctx.roundRect(46, 48, 12, 28, 4);
    ctx.roundRect(178, 42, 16, 40, 5);
    ctx.roundRect(198, 48, 12, 28, 4);
    ctx.fill();

    ctx.fillStyle = isLightColor(bgColor) ? '#0F172A' : '#FFFFFF';
    ctx.font = '800 84px "YekanBakh", Tahoma, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(gymName), 128, 164);
    return c.toDataURL('image/png');
  }

  function toMinutes(s) {
    const [h, m] = (s || '08:00').split(':').map(Number);
    return (isNaN(h) ? 8 : h) * 60 + (isNaN(m) ? 0 : m);
  }

  function generateTimeSlots(startStr, endStr, durationMin) {
    const start = toMinutes(startStr);
    const end = toMinutes(endStr);
    const dur = Math.max(15, parseInt(durationMin, 10) || 60);
    const out = [];
    for (let cur = start; cur <= end && out.length < 32; cur += dur) {
      const hh = String(Math.floor(cur / 60) % 24).padStart(2, '0');
      const mm = String(cur % 60).padStart(2, '0');
      out.push(`${hh}:${mm}`);
    }
    return out;
  }

  function detectDuration(slots) {
    if (!slots || slots.length < 2) return 90;
    const diff = toMinutes(slots[1]) - toMinutes(slots[0]);
    return [45, 60, 75, 90, 120].includes(diff) ? diff : 90;
  }

  async function applyTaskbarIcon(dataUrl) {
    try {
      let link = document.querySelector("link[rel~='icon']");
      if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
      link.href = dataUrl;
      if (window.__TAURI__?.window && window.__TAURI__?.image) {
        const res = await fetch(dataUrl);
        const buf = new Uint8Array(await res.arrayBuffer());
        const img = await window.__TAURI__.image.Image.fromBytes(buf);
        await window.__TAURI__.window.getCurrentWindow().setIcon(img);
      }
    } catch (_) {}
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_CONFIG, ...parsed, colors: { ...DEFAULT_CONFIG.colors, ...(parsed.colors || {}) } };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    }
  }

  function saveConfig(cfg) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    window.GymBrand = cfg;
    applyBranding(cfg);
  }

  function applyBranding(cfg) {
    const dir = cfg.lang === 'en' ? 'ltr' : 'rtl';
    const { bg, surface, accent } = cfg.colors;
    const light = isLightColor(bg);
    const accRgb = hexToRgb(accent);
    const accBright = light ? accent : lighten(accent, 28);
    const btnText = isLightColor(accent) ? '#0A0C10' : '#FFFFFF';
    const ink = light ? '#0F172A' : '#F4F5F7';
    const muted = light ? '#475569' : '#949BA9';
    const line = light ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.08)';

    document.documentElement.lang = cfg.lang;
    document.documentElement.dir = dir;
    document.title = cfg.gymName || DEFAULT_CONFIG.gymName;

    const root = document.documentElement.style;
    root.setProperty('--bg', bg);
    root.setProperty('--surface', surface);
    root.setProperty('--surface-2', light ? '#F8FAFC' : lighten(surface, 10));
    root.setProperty('--line', line);
    root.setProperty('--line-strong', `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, 0.42)`);
    root.setProperty('--gold', accent);
    root.setProperty('--gold-bright', accBright);
    root.setProperty('--gold-soft', `rgba(${accRgb.r}, ${accRgb.g}, ${accRgb.b}, 0.14)`);
    root.setProperty('--ink', ink);
    root.setProperty('--muted', muted);

    let styleEl = document.getElementById('wl-theme-overrides');
    if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'wl-theme-overrides'; document.head.appendChild(styleEl); }
    styleEl.textContent = `
      body { background: radial-gradient(circle at 88% -10%, rgba(${accRgb.r},${accRgb.g},${accRgb.b},0.10), transparent 42%), var(--bg) !important; color: var(--ink) !important; }
      #loginScreen { background: radial-gradient(circle at 50% 15%, var(--surface) 0%, var(--bg) 75%) !important; }
      .login-card, .panel, aside, .modal-card { background: var(--surface) !important; border-color: var(--line) !important; color: var(--ink) !important; }
      input, select, textarea { background: ${light ? '#FFFFFF' : 'rgba(9,10,14,0.75)'} !important; color: var(--ink) !important; border-color: var(--line) !important; }
      .btn:not(.btn-ghost):not(.btn-danger) { background: linear-gradient(135deg, var(--gold-bright) 0%, var(--gold) 100%) !important; color: ${btnText} !important; }
      .btn-ghost { background: ${light ? 'rgba(15,23,42,0.05)' : 'rgba(255,255,255,0.05)'} !important; color: var(--ink) !important; }
      .table-wrap, .chart-box, .preview-box { background: ${light ? 'rgba(15,23,42,0.02)' : 'rgba(9,10,14,0.45)'} !important; }
      .stat-box, .st-item, .user-card, .quick-log-row { background: ${light ? 'rgba(15,23,42,0.025)' : 'rgba(255,255,255,0.028)'} !important; }
    `;

    const finalLogo = cfg.logoDataUrl || generateAutoLogo(cfg.gymName, surface, accent);
    window.GymBrand.effectiveLogo = finalLogo;

    document.querySelectorAll('[data-brand-name]').forEach(el => { el.textContent = cfg.gymName; });
    document.querySelectorAll('[data-brand-tagline]').forEach(el => { if (cfg.tagline) el.textContent = cfg.tagline; });
    document.querySelectorAll('[data-brand-logo]').forEach(img => { img.src = finalLogo; img.style.display = 'inline-block'; });
    document.querySelectorAll('[data-brand-fallback]').forEach(el => { el.style.display = 'none'; });
    applyTaskbarIcon(finalLogo);
  }

  function refreshActiveViews() {
    const isVisible = id => {
      const el = document.getElementById(id);
      return el && !el.classList.contains('hidden');
    };
    if (isVisible('tab-cal') && typeof loadCalendar === 'function') loadCalendar();
    if (isVisible('tab-dash') && typeof loadDashboard === 'function') loadDashboard();
    if (isVisible('tab-finance') && typeof loadFinanceTab === 'function') loadFinanceTab();
  }

  async function openWizard(force = false) {
    const cfg = loadConfig();
    if (!force && cfg.configured) return;
    document.getElementById('wl-modal-overlay')?.remove();

    let studio = { ...DEFAULT_STUDIO };
    try {
      const loaded = await tauriInvoke('get_studio_config');
      if (loaded) studio = { ...DEFAULT_STUDIO, ...loaded };
    } catch (_) {}

    let tempLogo = cfg.logoDataUrl || '';
    let tempColors = { ...cfg.colors };
    let tempThemeId = cfg.themeId || 'dark-gold';
    const isFirstRun = !cfg.configured;

    const overlay = document.createElement('div');
    overlay.id = 'wl-modal-overlay';
    overlay.style.cssText = `position:fixed;inset:0;background:rgba(5,8,15,0.84);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;z-index:99999;padding:16px;overflow-y:auto;`;

    const presetButtons = PRESETS.map(p => `
      <button type="button" class="wl-preset-btn" data-id="${p.id}" style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:10px;border:2px solid ${tempThemeId === p.id ? p.accent : '#334155'};background:${p.surface};color:${p.mode === 'light' ? '#0f172a' : '#f8fafc'};cursor:pointer;font-size:11.5px;font-weight:600;font-family:inherit;">
        <span style="display:flex;gap:3px;">
          <span style="width:11px;height:11px;border-radius:50%;background:${p.bg};border:1px solid #64748b;"></span>
          <span style="width:11px;height:11px;border-radius:50%;background:${p.surface};border:1px solid #64748b;"></span>
          <span style="width:11px;height:11px;border-radius:50%;background:${p.accent};"></span>
        </span>
        <span>${p.name}</span>
      </button>`).join('');

    const firstSlot = studio.slots[0] || '08:00';
    const lastSlot = studio.slots[studio.slots.length - 1] || '20:00';
    const detectedDur = detectDuration(studio.slots);

    overlay.innerHTML = `
      <div dir="rtl" style="background:#11151f;color:#f8fafc;width:100%;max-width:800px;border-radius:18px;padding:24px;border:1px solid rgba(255,255,255,0.12);box-shadow:0 24px 60px rgba(0,0,0,0.55);max-height:92vh;overflow-y:auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <div>
            <h2 style="margin:0;font-size:19px;">راه‌اندازی اختصاصی باشگاه (White-Label)</h2>
            <div style="display:flex;gap:8px;margin-top:8px;">
              <button type="button" id="wl-tab-1" style="padding:5px 12px;border-radius:99px;border:1px solid #CFA86E;background:rgba(207,168,110,0.18);color:#fff;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;">۱. برندینگ، تم و رمز</button>
              <button type="button" id="wl-tab-2" style="padding:5px 12px;border-radius:99px;border:1px solid #334155;background:transparent;color:#94a3b8;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;">۲. سانس‌ها، ظرفیت و ماژول‌ها</button>
            </div>
          </div>
          ${!isFirstRun ? '<button id="wl-close-x" style="background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">✕</button>' : ''}
        </div>

        <div id="wl-step-1" style="display:grid;grid-template-columns:1.25fr 1fr;gap:18px;margin-top:14px;">
          <div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
              <div><label style="color:#cbd5e1;font-size:12px;">نام باشگاه یا برند مربی:</label><input id="wl-name" value="${cfg.gymName}" /></div>
              <div>
                <label style="color:#cbd5e1;font-size:12px;">زبان برنامه:</label>
                <select id="wl-lang">
                  <option value="fa" ${cfg.lang === 'fa' ? 'selected' : ''}>فارسی (Persian)</option>
                  <option value="en" ${cfg.lang === 'en' ? 'selected' : ''}>English</option>
                  <option value="ar" ${cfg.lang === 'ar' ? 'selected' : ''}>العربية (Arabic)</option>
                </select>
              </div>
            </div>

            <div style="margin-bottom:10px;">
              <label style="color:#cbd5e1;font-size:12px;">شعار یا زیرعنوان (اختیاری):</label>
              <input id="wl-tagline" value="${cfg.tagline}" />
            </div>

            ${isFirstRun ? `
            <div style="margin-bottom:12px;padding:11px;border-radius:10px;background:rgba(207,168,110,0.08);border:1px solid rgba(207,168,110,0.35);">
              <label style="color:#E6C797;font-size:12px;font-weight:700;">رمز عبور ورود مدیر اصلی (حداقل ۴ کاراکتر، خالی = 1234):</label>
              <input id="wl-admin-pin" type="password" placeholder="مثلاً 1234 یا رمز دلخواه شما" />
            </div>` : ''}

            <div style="margin-bottom:12px;padding:11px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid #263042;">
              <label style="color:#cbd5e1;font-size:12px;font-weight:700;">لوگوی باشگاه (اختیاری):</label>
              <div style="font-size:11px;color:#94a3b8;margin-bottom:8px;">فرمت پیشنهادی: PNG شفاف یا SVG مربعی. اگر خالی باشد، لوگوی دمبل خودکار ساخته می‌شود.</div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <input id="wl-logo-input" type="file" accept="image/png,image/svg+xml,image/jpeg,image/webp" style="font-size:11.5px;flex:1;" />
                <button type="button" id="wl-remove-logo" style="padding:6px 10px;border-radius:8px;border:1px solid #475569;background:transparent;color:#cbd5e1;font-size:11px;cursor:pointer;">لوگوی خودکار</button>
              </div>
            </div>

            <label style="color:#cbd5e1;font-size:12px;font-weight:700;">انتخاب تم رنگی (پریست یا کاستوم ۳ رنگه):</label>
            <div style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px;">${presetButtons}</div>

            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
              <div style="display:flex;align-items:center;gap:6px;background:#0b0e15;padding:6px 8px;border-radius:8px;border:1px solid #334155;"><input id="wl-c-bg" type="color" value="${tempColors.bg}" style="width:28px;height:24px;padding:0;border:none;background:none;cursor:pointer;" /><span style="font-size:11px;">پس‌زمینه</span></div>
              <div style="display:flex;align-items:center;gap:6px;background:#0b0e15;padding:6px 8px;border-radius:8px;border:1px solid #334155;"><input id="wl-c-surf" type="color" value="${tempColors.surface}" style="width:28px;height:24px;padding:0;border:none;background:none;cursor:pointer;" /><span style="font-size:11px;">کارت‌ها</span></div>
              <div style="display:flex;align-items:center;gap:6px;background:#0b0e15;padding:6px 8px;border-radius:8px;border:1px solid #334155;"><input id="wl-c-acc" type="color" value="${tempColors.accent}" style="width:28px;height:24px;padding:0;border:none;background:none;cursor:pointer;" /><span style="font-size:11px;">رنگ اصلی</span></div>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;justify-content:space-between;">
            <div>
              <div style="font-size:12px;color:#cbd5e1;font-weight:700;margin-bottom:8px;">پیش‌نمایش زنده ظاهر برنامه</div>
              <div id="wl-live-preview" style="border-radius:14px;padding:14px;border:1px solid #334155;">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">
                  <img id="wl-prev-logo" style="width:44px;height:44px;border-radius:10px;object-fit:contain;" />
                  <div><div id="wl-prev-name" style="font-weight:800;font-size:14px;"></div><div id="wl-prev-tag" style="font-size:11px;opacity:0.75;"></div></div>
                </div>
                <div id="wl-prev-card" style="border-radius:10px;padding:12px;">
                  <div style="font-size:11px;opacity:0.75;">شاگردان فعال</div>
                  <div id="wl-prev-num" style="font-size:20px;font-weight:800;margin:2px 0 8px;">24</div>
                  <div id="wl-prev-btn" style="text-align:center;padding:8px;border-radius:8px;font-size:12px;font-weight:700;">دکمه اصلی برنامه</div>
                </div>
              </div>
            </div>
            <button type="button" id="wl-next-btn" style="width:100%;margin-top:14px;padding:12px;border:none;border-radius:10px;font-weight:800;font-size:13.5px;cursor:pointer;font-family:inherit;">مرحله بعد: تنظیم سانس‌ها و ظرفیت ←</button>
          </div>
        </div>

        <div id="wl-step-2" style="display:none;margin-top:14px;">
          <div style="padding:14px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid #263042;margin-bottom:14px;">
            <div style="font-weight:700;font-size:13px;margin-bottom:10px;color:#E6C797;">ساخت خودکار بازه‌های زمانی (سانس‌های کلاس)</div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px;align-items:end;">
              <div><label style="color:#cbd5e1;font-size:11.5px;">ساعت شروع (اولین سانس)</label><input id="wl-start-t" type="time" value="${firstSlot}" dir="ltr" /></div>
              <div><label style="color:#cbd5e1;font-size:11.5px;">ساعت آخرین سانس</label><input id="wl-end-t" type="time" value="${lastSlot}" dir="ltr" /></div>
              <div>
                <label style="color:#cbd5e1;font-size:11.5px;">طول هر سانس (دقیقه)</label>
                <select id="wl-dur-t">
                  <option value="45" ${detectedDur === 45 ? 'selected' : ''}>۴۵ دقیقه</option>
                  <option value="60" ${detectedDur === 60 ? 'selected' : ''}>۶۰ دقیقه (۱ ساعت)</option>
                  <option value="75" ${detectedDur === 75 ? 'selected' : ''}>۷۵ دقیقه</option>
                  <option value="90" ${detectedDur === 90 ? 'selected' : ''}>۹۰ دقیقه (۱.۵ ساعت)</option>
                  <option value="120" ${detectedDur === 120 ? 'selected' : ''}>۱۲۰ دقیقه (۲ ساعت)</option>
                </select>
              </div>
              <button type="button" id="wl-gen-slots" style="padding:10px 14px;border-radius:9px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit;">ساخت سانس‌ها</button>
            </div>
            <div style="margin-top:10px;">
              <label style="color:#cbd5e1;font-size:11.5px;">لیست نهایی سانس‌ها (<span id="wl-slots-cnt">${studio.slots.length}</span> سانس — قابل ویرایش دستی):</label>
              <input id="wl-slots-list" dir="ltr" value="${studio.slots.join(', ')}" />
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 2fr;gap:12px;margin-bottom:14px;">
            <div style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid #263042;">
              <label style="color:#cbd5e1;font-size:12px;font-weight:700;">ظرفیت هر سانس (چند نفر هم‌زمان؟)</label>
              <input id="wl-max-cap" type="number" min="1" max="20" value="${studio.max_capacity}" style="margin-top:6px;" />
              <div style="font-size:11px;color:#94a3b8;margin-top:4px;">مثلاً ۱ برای خصوصی تک‌نفره، ۲ تا ۶ برای نیمه‌خصوصی</div>
            </div>
            <div style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid #263042;">
              <label style="color:#cbd5e1;font-size:12px;font-weight:700;">انواع برنامه / پکیج‌های باشگاه (با کاما جدا کنید)</label>
              <input id="wl-progs" value="${studio.program_types.join('، ')}" style="margin-top:6px;" />
              <div style="font-size:11px;color:#94a3b8;margin-top:4px;">مثال: خصوصی، نیمه‌خصوصی، کراس‌فیت، آنلاین</div>
            </div>
          </div>

          <div style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid #263042;margin-bottom:14px;">
            <div style="font-size:12px;color:#cbd5e1;font-weight:700;margin-bottom:8px;">بخش‌های (ماژول‌های) فعال در نرم‌افزار:</div>
            <div style="display:flex;flex-wrap:wrap;gap:14px;">
              <label class="check-row"><input id="wl-m-cal" type="checkbox" ${studio.enable_calendar ? 'checked' : ''} /><span>جدول هفتگی</span></label>
              <label class="check-row"><input id="wl-m-work" type="checkbox" ${studio.enable_workouts ? 'checked' : ''} /><span>برنامه تمرینی</span></label>
              <label class="check-row"><input id="wl-m-body" type="checkbox" ${studio.enable_body ? 'checked' : ''} /><span>بادی آنالیز</span></label>
              <label class="check-row"><input id="wl-m-fin" type="checkbox" ${studio.enable_finance ? 'checked' : ''} /><span>ماژول مالی و شهریه</span></label>
              <label class="check-row"><input id="wl-m-exp" type="checkbox" ${studio.enable_expenses ? 'checked' : ''} ${studio.enable_finance ? '' : 'disabled'} /><span>هزینه‌های جاری</span></label>
            </div>
          </div>

          <div id="wl-err" style="color:#f87171;font-size:12px;margin-bottom:8px;"></div>
          <div style="display:flex;gap:10px;">
            <button type="button" id="wl-back-btn" style="padding:12px 18px;border-radius:10px;border:1px solid #475569;background:transparent;color:#cbd5e1;font-weight:700;cursor:pointer;font-family:inherit;">→ مرحله قبل</button>
            <button type="button" id="wl-save" style="flex:1;padding:12px;border:none;border-radius:10px;font-weight:800;font-size:13.5px;cursor:pointer;font-family:inherit;">ذخیره نهایی و اعمال روی برنامه</button>
          </div>
        </div>
      </div>`;

    document.body.appendChild(overlay);

    function setStep(step) {
      document.getElementById('wl-step-1').style.display = step === 1 ? 'grid' : 'none';
      document.getElementById('wl-step-2').style.display = step === 2 ? 'block' : 'none';
      const t1 = document.getElementById('wl-tab-1');
      const t2 = document.getElementById('wl-tab-2');
      t1.style.borderColor = step === 1 ? tempColors.accent : '#334155';
      t1.style.color = step === 1 ? '#fff' : '#94a3b8';
      t1.style.background = step === 1 ? 'rgba(207,168,110,0.18)' : 'transparent';
      t2.style.borderColor = step === 2 ? tempColors.accent : '#334155';
      t2.style.color = step === 2 ? '#fff' : '#94a3b8';
      t2.style.background = step === 2 ? 'rgba(207,168,110,0.18)' : 'transparent';
    }

    function updatePreview() {
      const nameVal = document.getElementById('wl-name').value.trim() || DEFAULT_CONFIG.gymName;
      const tagVal = document.getElementById('wl-tagline').value.trim();
      const light = isLightColor(tempColors.bg);
      const btnText = isLightColor(tempColors.accent) ? '#0A0C10' : '#FFFFFF';
      const box = document.getElementById('wl-live-preview');
      box.style.background = tempColors.bg; box.style.color = light ? '#0F172A' : '#F8FAFC';
      const card = document.getElementById('wl-prev-card');
      card.style.background = tempColors.surface; card.style.border = `1px solid ${light ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.1)'}`;
      document.getElementById('wl-prev-name').textContent = nameVal;
      document.getElementById('wl-prev-name').style.color = tempColors.accent;
      document.getElementById('wl-prev-tag').textContent = tagVal;
      document.getElementById('wl-prev-num').style.color = tempColors.accent;
      const pb = document.getElementById('wl-prev-btn'); pb.style.background = tempColors.accent; pb.style.color = btnText;
      const nb = document.getElementById('wl-next-btn'); nb.style.background = tempColors.accent; nb.style.color = btnText;
      const sb = document.getElementById('wl-save'); sb.style.background = tempColors.accent; sb.style.color = btnText;
      document.getElementById('wl-prev-logo').src = tempLogo || generateAutoLogo(nameVal, tempColors.surface, tempColors.accent);
    }

    function refreshAutoSlots() {
      const list = generateTimeSlots(
        document.getElementById('wl-start-t').value,
        document.getElementById('wl-end-t').value,
        document.getElementById('wl-dur-t').value
      );
      if (list.length) {
        document.getElementById('wl-slots-list').value = list.join(', ');
        document.getElementById('wl-slots-cnt').textContent = list.length;
      }
    }

    if (document.getElementById('wl-close-x')) document.getElementById('wl-close-x').onclick = () => overlay.remove();
    document.getElementById('wl-tab-1').onclick = () => setStep(1);
    document.getElementById('wl-tab-2').onclick = () => setStep(2);
    document.getElementById('wl-next-btn').onclick = () => setStep(2);
    document.getElementById('wl-back-btn').onclick = () => setStep(1);
    document.getElementById('wl-gen-slots').onclick = refreshAutoSlots;
    document.getElementById('wl-dur-t').onchange = refreshAutoSlots;
    document.getElementById('wl-slots-list').oninput = (e) => {
      const cnt = e.target.value.split(/[,،\n]+/).map(s => s.trim()).filter(Boolean).length;
      document.getElementById('wl-slots-cnt').textContent = cnt;
    };
    document.getElementById('wl-m-fin').onchange = (e) => {
      const exp = document.getElementById('wl-m-exp');
      exp.disabled = !e.target.checked;
      if (!e.target.checked) exp.checked = false;
    };

    overlay.querySelectorAll('.wl-preset-btn').forEach(btn => {
      btn.onclick = () => {
        const p = PRESETS.find(x => x.id === btn.dataset.id);
        if (!p) return;
        tempThemeId = p.id; tempColors = { bg: p.bg, surface: p.surface, accent: p.accent };
        document.getElementById('wl-c-bg').value = p.bg;
        document.getElementById('wl-c-surf').value = p.surface;
        document.getElementById('wl-c-acc').value = p.accent;
        updatePreview();
      };
    });
    ['wl-c-bg', 'wl-c-surf', 'wl-c-acc'].forEach((id, idx) => {
      document.getElementById(id).oninput = (e) => {
        tempThemeId = 'custom';
        if (idx === 0) tempColors.bg = e.target.value;
        if (idx === 1) tempColors.surface = e.target.value;
        if (idx === 2) tempColors.accent = e.target.value;
        updatePreview();
      };
    });
    document.getElementById('wl-name').oninput = updatePreview;
    document.getElementById('wl-tagline').oninput = updatePreview;
    document.getElementById('wl-logo-input').onchange = (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      const r = new FileReader(); r.onload = () => { tempLogo = r.result; updatePreview(); }; r.readAsDataURL(f);
    };
    document.getElementById('wl-remove-logo').onclick = () => { tempLogo = ''; document.getElementById('wl-logo-input').value = ''; updatePreview(); };

    document.getElementById('wl-save').onclick = async () => {
      const pinInput = document.getElementById('wl-admin-pin');
      const errEl = document.getElementById('wl-err');
      errEl.textContent = '';

      const slots = (document.getElementById('wl-slots-list').value || '')
        .split(/[,،\n]+/).map(s => s.trim()).filter(Boolean);
      const program_types = (document.getElementById('wl-progs').value || '')
        .split(/[,،\n]+/).map(s => s.trim()).filter(Boolean);
      const max_capacity = Math.max(1, Math.min(20, parseInt(document.getElementById('wl-max-cap').value || '2', 10)));
      const enable_finance = !!document.getElementById('wl-m-fin').checked;

      const studioPayload = {
        slots: slots.length ? slots : DEFAULT_STUDIO.slots,
        max_capacity,
        program_types: program_types.length ? program_types : DEFAULT_STUDIO.program_types,
        enable_calendar: !!document.getElementById('wl-m-cal').checked,
        enable_workouts: !!document.getElementById('wl-m-work').checked,
        enable_body: !!document.getElementById('wl-m-body').checked,
        enable_finance,
        enable_expenses: enable_finance && !!document.getElementById('wl-m-exp').checked
      };

      try {
        await tauriInvoke('save_studio_config_cmd', { cfg: studioPayload });
      } catch (e) {
        errEl.textContent = 'برای ذخیره تنظیمات سانس‌ها و ظرفیت، ابتدا با حساب مدیر وارد سامانه شوید. (' + String(e) + ')';
        return;
      }

      if (isFirstRun) {
        const chosenPin = (pinInput && pinInput.value.trim()) ? pinInput.value.trim() : '1234';
        if (chosenPin.length < 4) {
          setStep(1);
          errEl.textContent = 'رمز عبور مدیر باید حداقل ۴ کاراکتر باشد.';
          return;
        }
        try {
          await tauriInvoke('setup_admin_pin', { newPin: chosenPin, displayName: 'مدیریت و مربی اصلی' });
        } catch (e) {
          errEl.textContent = String(e);
          return;
        }
      }

      saveConfig({
        configured: true,
        lang: document.getElementById('wl-lang').value,
        gymName: document.getElementById('wl-name').value.trim() || DEFAULT_CONFIG.gymName,
        tagline: document.getElementById('wl-tagline').value.trim(),
        logoDataUrl: tempLogo,
        themeId: tempThemeId,
        colors: { ...tempColors }
      });

      await window.syncStudioConfig();
      if (typeof loadModuleSettings === 'function') await loadModuleSettings();
      refreshActiveViews();
      if (typeof showToast === 'function') showToast('تنظیمات برندینگ، سانس‌ها و ظرفیت با موفقیت اعمال شد.');
      overlay.remove();
    };

    updatePreview();
    setStep(1);
  }

  window.showOnboardingIfNeeded = function (force = false) {
    if (!force && localStorage.getItem(ONBOARD_KEY) === '1') return;
    document.getElementById('wl-onboard-overlay')?.remove();
    const div = document.createElement('div');
    div.id = 'wl-onboard-overlay';
    div.style.cssText = `position:fixed;inset:0;background:rgba(5,8,15,0.78);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;z-index:99998;padding:16px;`;
    div.innerHTML = `
      <div dir="rtl" class="modal-card" style="max-width:560px;">
        <h2 style="margin:0 0 8px;color:var(--gold-bright);">خوش آمدید! راهنمای سریع بخش‌های نرم‌افزار</h2>
        <div style="font-size:12.5px;line-height:1.9;color:var(--ink);">
          <div><b>۱. داشبورد امروز:</b> نمایش جلسات امروز، ثبت سریع حضور/غیاب، هشدار تمدیدها و خروجی گزارش مدیریتی A4.</div>
          <div><b>۲. جدول هفتگی باشگاه:</b> نمای ماتریسی کل هفته بر اساس سانس‌ها و ظرفیت دلخواه شما (با قابلیت رزرو جلسه آموزش).</div>
          <div><b>۳. شاگردان و پرونده:</b> ثبت شاگرد، چیدمان خودکار جلسات، برنامه تمرینی (پلن ۱/۲/۳)، نمودار بادی آنالیز و فریز دوره.</div>
          <div><b>۴. تعطیلات رسمی:</b> مدیریت روزهای تعطیل + قابلیت <b>ایمپورت هوشمند با هوش مصنوعی</b> برای هر سال و کشور.</div>
          <div><b>۵. بکاپ و تنظیمات استودیو:</b> تغییر سانس‌ها، ظرفیت کلاس، انواع برنامه، روشن/خاموش کردن ماژول‌ها (مثل بخش مالی) و بکاپ خودکار.</div>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:18px;">
          <button id="wl-onboard-ok" class="btn">متوجه شدم، شروع کار</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    document.getElementById('wl-onboard-ok').onclick = () => {
      localStorage.setItem(ONBOARD_KEY, '1');
      div.remove();
    };
  };

  window.syncStudioConfig = async function () {
    try {
      const cfg = await tauriInvoke('get_studio_config');
      window.StudioConfig = cfg;

      ['sTime', 'rnTime', 'brTime', 'ssTime'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const cur = el.value;
        el.innerHTML = cfg.slots.map(s => `<option value="${s}">${s}</option>`).join('');
        if (cfg.slots.includes(cur)) el.value = cur;
      });

      ['sProg', 'rnProg'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const cur = el.value;
        el.innerHTML = cfg.program_types.map(p => `<option value="${p}">${p}</option>`).join('');
        if (cfg.program_types.includes(cur)) el.value = cur;
      });

      const shiftOpts = `<option value="auto">خودکار</option>` + Array.from({ length: cfg.max_capacity }, (_, i) => `<option value="${i + 1}">شیفت ${i + 1}</option>`).join('');
      ['sShiftPref', 'rnShift', 'brShift', 'ssShift'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = shiftOpts;
      });

      const elSlots = document.getElementById('cfgSlots');
      if (elSlots) elSlots.value = cfg.slots.join(', ');
      const elCap = document.getElementById('cfgMaxCap');
      if (elCap) elCap.value = cfg.max_capacity;
      const elProgs = document.getElementById('cfgPrograms');
      if (elProgs) elProgs.value = cfg.program_types.join('، ');
      if (document.getElementById('modEnableCal')) document.getElementById('modEnableCal').checked = cfg.enable_calendar;
      if (document.getElementById('modEnableWorkouts')) document.getElementById('modEnableWorkouts').checked = cfg.enable_workouts;
      if (document.getElementById('modEnableBody')) document.getElementById('modEnableBody').checked = cfg.enable_body;
      if (document.getElementById('modEnableFinance')) document.getElementById('modEnableFinance').checked = cfg.enable_finance;
      if (document.getElementById('modEnableExpenses')) {
        document.getElementById('modEnableExpenses').disabled = !cfg.enable_finance;
        document.getElementById('modEnableExpenses').checked = cfg.enable_expenses;
      }

      const navCal = document.getElementById('navCal');
      if (navCal) navCal.classList.toggle('hidden', !cfg.enable_calendar);
      const subPlans = document.getElementById('subBtnPlans');
      if (subPlans && !cfg.enable_workouts) subPlans.classList.add('hidden');
      const subBody = document.getElementById('subBtnBody');
      if (subBody && !cfg.enable_body) subBody.classList.add('hidden');
    } catch (_) {}
  };

  window.saveStudioConfigAction = async function (btn) {
    const slots = (document.getElementById('cfgSlots')?.value || '')
      .split(/[,،\n]+/).map(s => s.trim()).filter(Boolean);
    const program_types = (document.getElementById('cfgPrograms')?.value || '')
      .split(/[,،\n]+/).map(s => s.trim()).filter(Boolean);
    const max_capacity = parseInt(document.getElementById('cfgMaxCap')?.value || '2', 10);
    const enable_finance = !!document.getElementById('modEnableFinance')?.checked;
    const cfg = {
      slots: slots.length ? slots : DEFAULT_STUDIO.slots,
      max_capacity: Math.max(1, Math.min(20, max_capacity || 2)),
      program_types: program_types.length ? program_types : DEFAULT_STUDIO.program_types,
      enable_calendar: !!document.getElementById('modEnableCal')?.checked,
      enable_workouts: !!document.getElementById('modEnableWorkouts')?.checked,
      enable_body: !!document.getElementById('modEnableBody')?.checked,
      enable_finance,
      enable_expenses: enable_finance && !!document.getElementById('modEnableExpenses')?.checked
    };
    if (btn) btn.disabled = true;
    try {
      await tauriInvoke('save_studio_config_cmd', { cfg });
      await window.syncStudioConfig();
      if (typeof loadModuleSettings === 'function') await loadModuleSettings();
      refreshActiveViews();
      if (typeof showToast === 'function') showToast('تنظیمات استودیو و ماژول‌ها با موفقیت ذخیره شد.');
    } catch (e) {
      if (typeof showToast === 'function') showToast(String(e), true);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.copyAiHolidayPrompt = function () {
    const prompt = `لیست تمام تعطیلات رسمی ایران در سال 1406 را فقط و فقط در قالب زیر (در هر خط یک تاریخ شمسی و عنوان با کاما) بدون هیچ توضیح اضافه‌ای بنویس:\n1406/01/01,عید نوروز`;
    navigator.clipboard.writeText(prompt).then(() => {
      if (typeof showToast === 'function') showToast('پرامپت آماده کپی شد! در هوش مصنوعی پیست کنید و خروجی را در کادر زیر وارد کنید.');
    });
  };

  window.importHolidaysTextAction = async function (btn) {
    const rawText = document.getElementById('hBulkText')?.value || '';
    if (!rawText.trim()) return typeof showToast === 'function' && showToast('ابتدا لیست تاریخ‌ها را در کادر وارد کنید.', true);
    if (btn) btn.disabled = true;
    try {
      const msg = await tauriInvoke('import_holidays_text', { rawText });
      document.getElementById('hBulkText').value = '';
      if (typeof showToast === 'function') showToast(msg);
      if (typeof loadHolidays === 'function') loadHolidays();
    } catch (e) {
      if (typeof showToast === 'function') showToast(String(e), true);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  function injectFloatingButton() {
    if (document.getElementById('wl-floating-btn')) return;
    const btn = document.createElement('button');
    btn.id = 'wl-floating-btn';
    btn.innerHTML = '🎨 برندینگ و تم';
    btn.style.cssText = `position:fixed;bottom:16px;left:16px;z-index:9999;padding:8px 14px;border-radius:999px;border:1px solid var(--line-strong);background:var(--surface);color:var(--ink);font-size:12px;font-weight:700;box-shadow:0 6px 18px rgba(0,0,0,0.28);cursor:pointer;font-family:inherit;`;
    btn.onclick = () => openWizard(true);
    document.body.appendChild(btn);
  }

  window.GymBrand = loadConfig();
  window.openBrandWizard = () => openWizard(true);

  document.addEventListener('DOMContentLoaded', async () => {
    const cfg = loadConfig();
    applyBranding(cfg);
    injectFloatingButton();
    window.syncStudioConfig();

    let setupDone = false;
    try {
      setupDone = await tauriInvoke('is_setup_done');
    } catch (_) {
      setupDone = !!cfg.configured;
    }

    if (!setupDone) {
      cfg.configured = false;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
      openWizard(true);
    }
  });
})();