const invoke = (...args) => window.__TAURI__.core.invoke(...args);

let currentUser = null;
let archiveMode = false;
let allStudents = [];
let selectedStudent = null;
let editingStudentCode = null;

let currentWorkouts = [];
let currentMetrics = [];
let currentPlans = [];
let currentSchedule = { sessions: [], freezes: [] };
let allHolidays = [];
let activeHolidayFilter = "all";
let allUsers = [];

let activeBodyChartKey = "weight_kg";
let activeExerciseName = "";
let selectedPlanId = null;
let selectedPlanDayId = null;
let editingPlanState = { makeNew: true, planId: null };
let editingUserId = null;

let weekOffset = 0;
let pendingEduSlot = null;
let renewingStudent = null;
let confirmResolver = null;

let moduleSettings = { enable_finance: false, enable_expenses: false };
let activeInstallmentId = null;

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtToman(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function showToast(msg, isErr = false) {
  const el = document.getElementById("statusToast");
  el.textContent = msg;
  el.className = `toast ${isErr ? "toast-err" : "toast-ok"}`;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 5500);
}

async function withBusy(btn, fn) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } finally {
    if (btn) btn.disabled = false;
  }
}

function askConfirm(message) {
  return new Promise(resolve => {
    confirmResolver = resolve;
    document.getElementById("confirmModalText").textContent = message;
    document.getElementById("confirmModalBackdrop").classList.remove("hidden");
    document.getElementById("confirmModalOk").focus();
  });
}

function resolveConfirm(val) {
  document.getElementById("confirmModalBackdrop").classList.add("hidden");
  if (confirmResolver) {
    const fn = confirmResolver;
    confirmResolver = null;
    fn(val);
  }
}

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (!document.getElementById("confirmModalBackdrop").classList.contains("hidden")) {
    resolveConfirm(false);
    return;
  }
  const instMod = document.getElementById("installmentModalBackdrop");
  if (instMod && !instMod.classList.contains("hidden")) {
    closeInstallmentModal();
    return;
  }
  const mgmtMod = document.getElementById("mgmtReportModalBackdrop");
  if (mgmtMod && !mgmtMod.classList.contains("hidden")) {
    closeMgmtReportModal();
    return;
  }
  if (!document.getElementById("userModalBackdrop").classList.contains("hidden")) {
    closeUserModal();
    return;
  }
  if (!document.getElementById("planModalBackdrop").classList.contains("hidden")) {
    closePlanBuilder();
    return;
  }
  if (!document.getElementById("renewModalBackdrop").classList.contains("hidden")) {
    closeRenewModal();
    return;
  }
  if (!document.getElementById("eduModal").classList.contains("hidden")) {
    closeEduModal();
  }
});

// ---------------- راه‌اندازی صفحه ورود ----------------
async function loadLoginUsers() {
  try {
    const users = await invoke("list_login_users");
    const sel = document.getElementById("loginUserSelect");
    sel.innerHTML = users
      .map(u => `<option value="${esc(u.username)}">${esc(u.display_name)} (${esc(u.role_label)})</option>`)
      .join("");
  } catch (e) {
    document.getElementById("loginErr").textContent = String(e);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  loadLoginUsers();
  loadModuleSettings();
  setTimeout(() => checkClockStatus(false), 600);
  document.getElementById("pinInput").focus();
});

function hasSystemAccess() {
  return !!(currentUser && (currentUser.is_superadmin || currentUser.can_manage_system));
}

function hasHolidayAccess() {
  return !!(currentUser && (currentUser.is_superadmin || currentUser.can_manage_holidays));
}

function applyPermissionsUI() {
  const isSys = hasSystemAccess();
  document.querySelectorAll(".system-only").forEach(el => {
    el.classList.toggle("hidden", !isSys);
  });

  const canHol = hasHolidayAccess();
  document.getElementById("holidayAdminPanel").classList.toggle("hidden", !canHol);
  document.getElementById("thHolidayDel").classList.toggle("hidden", !canHol);

  document.getElementById("btnOpenNewSt").classList.toggle("hidden", !(currentUser && currentUser.can_manage_students));
  applyModuleVisibility();
}

async function doLogin() {
  const username = document.getElementById("loginUserSelect").value;
  const password = document.getElementById("pinInput").value.trim();
  const errEl = document.getElementById("loginErr");
  const btn = document.getElementById("btnLoginSubmit");
  errEl.textContent = "";
  if (!username || !password) {
    errEl.textContent = "لطفاً حساب کاربری و رمز عبور را وارد کنید.";
    return;
  }
  await withBusy(btn, async () => {
    try {
      currentUser = await invoke("login", { username, password });
      document.getElementById("pinInput").value = "";
      document.getElementById("loginScreen").classList.add("hidden");

      const badge = document.getElementById("roleBadge");
      const mLbl = currentUser.male_access === "full" ? "آقایان: کامل" : currentUser.male_access === "basic" ? "آقایان: پایه" : "آقایان: مخفی";
      const fLbl = currentUser.female_access === "full" ? "بانوان: کامل" : currentUser.female_access === "basic" ? "بانوان: پایه" : "بانوان: مخفی";
      badge.innerHTML = `<div>${esc(currentUser.display_name)}</div><div style="font-size:10.5px;opacity:0.85;margin-top:2px;">${currentUser.is_superadmin ? "دسترسی کامل مدیریت" : `${fLbl} • ${mLbl}`}</div>`;

      await loadModuleSettings();
      applyPermissionsUI();
      selectedStudent = null;
      document.getElementById("dossier").classList.add("hidden");
      document.getElementById("emptyState").classList.remove("hidden");
      switchTab("dash");
      if (window.syncStudioConfig) await window.syncStudioConfig();
      if (window.showOnboardingIfNeeded) window.showOnboardingIfNeeded();
      checkClockStatus(false);
    } catch (e) {
      errEl.textContent = String(e);
    }
  });
}

async function doLogout() {
  try { await invoke("logout"); } catch (_) {}
  currentUser = null;
  selectedStudent = null;
  allStudents = [];
  document.getElementById("dossier").classList.add("hidden");
  document.getElementById("emptyState").classList.remove("hidden");
  document.getElementById("pinInput").value = "";
  document.getElementById("loginErr").textContent = "";
  document.getElementById("loginScreen").classList.remove("hidden");
  await loadLoginUsers();
  document.getElementById("pinInput").focus();
}

// ---------------- ناوبری تب‌ها ----------------
function switchTab(name) {
  if ((name === "system" || name === "users") && !hasSystemAccess()) return;
  if (name === "finance" && !moduleSettings.enable_finance) name = "dash";

  ["dash", "cal", "students", "finance", "holidays", "users", "system"].forEach(t => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.classList.toggle("hidden", t !== name);
  });
  document.getElementById("navDash").classList.toggle("active", name === "dash");
  document.getElementById("navCal").classList.toggle("active", name === "cal");
  document.getElementById("navStudents").classList.toggle("active", name === "students");
  const navFin = document.getElementById("navFinance");
  if (navFin) navFin.classList.toggle("active", name === "finance");
  document.getElementById("navHolidays").classList.toggle("active", name === "holidays");
  document.getElementById("navUsers").classList.toggle("active", name === "users");
  document.getElementById("navSystem").classList.toggle("active", name === "system");

  if (name === "dash") loadDashboard();
  if (name === "cal") loadCalendar();
  if (name === "students") loadStudents();
  if (name === "finance") loadFinanceTab();
  if (name === "holidays") loadHolidays();
  if (name === "users") loadUsers();
  if (name === "system") {
    loadModuleSettings();
    if (window.syncStudioConfig) window.syncStudioConfig();
    loadBackups();
    loadAuditLogs();
  }
}

function switchDossierTab(tab) {
  if (!selectedStudent || !currentUser) return;
  const isFull = selectedStudent.access_level === "full";
  if (tab === "plans" && !(isFull && currentUser.can_manage_workouts)) tab = "schedule";
  if (tab === "body" && !(isFull && currentUser.can_manage_body)) tab = "schedule";
  if (tab === "finance" && !moduleSettings.enable_finance) tab = "schedule";

  ["plans", "body", "schedule", "finance"].forEach(t => {
    const el = document.getElementById(`sub-${t}`);
    if (el) el.classList.toggle("hidden", t !== tab);
  });
  document.getElementById("subBtnPlans").classList.toggle("active", tab === "plans");
  document.getElementById("subBtnBody").classList.toggle("active", tab === "body");
  document.getElementById("subBtnSchedule").classList.toggle("active", tab === "schedule");
  const subBtnFin = document.getElementById("subBtnFinance");
  if (subBtnFin) subBtnFin.classList.toggle("active", tab === "finance");

  if (tab === "plans") renderExerciseChart();
  else if (tab === "body") renderBodyDashboard();
  else if (tab === "schedule") loadStudentSchedule();
  else if (tab === "finance") loadStudentFinance(selectedStudent.code);
}

// ---------------- داشبورد امروز ----------------
async function loadDashboard() {
  try {
    const d = await invoke("get_dashboard");
    document.getElementById("dashToday").textContent = `${d.today_weekday} ${d.today_shamsi}`;
    document.getElementById("dashWeekRange").textContent = `هفته: ${d.week_range}`;
    document.getElementById("stActive").textContent = d.active_students;
    document.getElementById("stWeekTotal").textContent = d.week_total;
    document.getElementById("stWeekEdu").textContent = d.week_edu ? `شامل ${d.week_edu} جلسه آموزش` : "بدون جلسه آموزش";
    document.getElementById("stRenewals").textContent = `${d.renewals_week.length} / ${d.overdue_renewals.length}`;
    document.getElementById("stLastTwo").textContent = d.last_two.length;

    const canSched = currentUser && currentUser.can_manage_schedule;
    const allToday = [...d.today_sessions, ...d.today_edu];
    document.getElementById("todaySessionsList").innerHTML = allToday.length
      ? allToday.map(x => `
        <div class="st-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:default;">
          <div>
            <div style="font-weight:700;">${esc(x.title)} <span style="font-size:11px;color:var(--gold-bright);">(${esc(x.program_type)})</span></div>
            <div class="muted-sm">${esc(x.notes)} • وضعیت: ${esc(x.attendance || "آموزش")}</div>
          </div>
          ${x.kind === "session" && canSched ? `
            <div class="row-actions">
              <button class="btn btn-sm" onclick="setAttendance(${x.id},'حاضر')">حاضر</button>
              <button class="btn btn-ghost btn-sm" onclick="setAttendance(${x.id},'غایب')">غایب</button>
              <button class="btn btn-ghost btn-sm" onclick="setAttendance(${x.id},'لغو')">لغو</button>
            </div>` : ""}
        </div>`).join("")
      : "<div class='muted-sm'>امروز جلسه‌ای ثبت نشده است.</div>";

    const alerts = [
      ...d.overdue_renewals.map(a => ({ ...a, tag: "عقب‌افتاده", cls: "badge-warn" })),
      ...d.renewals_week.map(a => ({ ...a, tag: "تمدید این هفته", cls: "badge-gold" })),
      ...d.last_two.map(a => ({ ...a, tag: `${a.remaining} جلسه آخر`, cls: "badge-ok" }))
    ];
    document.getElementById("renewalsList").innerHTML = alerts.length
      ? alerts.map(a => `
        <div class="st-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;cursor:default;">
          <div>
            <div style="font-weight:700;">${esc(a.full_name)} <span class="mono muted-sm">(${esc(a.code)})</span> <span class="badge ${a.cls}">${a.tag}</span></div>
            <div class="muted-sm">آخرین جلسه: ${esc(a.last_session)} • دوره ${a.cycle}</div>
          </div>
          ${canSched ? `<button class="btn btn-sm" onclick="openRenewModalByCode('${esc(a.code)}')">تمدید</button>` : ""}
        </div>`).join("")
      : "<div class='muted-sm'>موردی برای تمدید وجود ندارد.</div>";
  } catch (e) {
    showToast(String(e), true);
  }
}

async function setAttendance(sessionId, status) {
  try {
    await invoke("mark_attendance", { sessionId, status });
    showToast(`وضعیت به «${status}» تغییر کرد.`);
    if (!document.getElementById("tab-dash").classList.contains("hidden")) loadDashboard();
    if (!document.getElementById("tab-cal").classList.contains("hidden")) loadCalendar();
    if (selectedStudent && !document.getElementById("sub-schedule").classList.contains("hidden")) loadStudentSchedule();
  } catch (e) {
    showToast(String(e), true);
  }
}

// ---------------- جدول هفتگی باشگاه ----------------
function changeWeek(dir) {
  weekOffset = dir === 0 ? 0 : weekOffset + dir;
  loadCalendar();
}

async function loadCalendar() {
  try {
    const c = await invoke("get_calendar_week", { offset: weekOffset });
    document.getElementById("calRange").textContent = c.week_range;
    const canSched = currentUser && currentUser.can_manage_schedule;
    const maxCap = c.max_capacity || 2;

    let html = `<thead><tr><th class="slot-col">ساعت</th>`;
    for (const d of c.days) {
      const cls = d.holiday ? "holiday" : (d.is_today ? "today" : "");
      html += `<th class="${cls}">${esc(d.weekday)}<div class="mono" style="font-size:11px;font-weight:400;">${esc(d.date_shamsi)}</div>${d.holiday ? `<div style="font-size:10px;">${esc(d.holiday)}</div>` : ""}</th>`;
    }
    html += `</tr></thead><tbody>`;

    for (const slot of c.slots) {
      html += `<tr><td class="slot-col mono">${esc(slot)}</td>`;
      for (const d of c.days) {
        const cell = c.grid[slot][d.date_iso];
        html += `<td>`;
        for (let sIdx = 1; sIdx <= maxCap; sIdx++) {
          const sh = String(sIdx);
          const item = cell[sh];
          if (!item) {
            html += `<div class="shift-card shift-empty" ${canSched ? `onclick="openEduModal('${d.date_iso}','${d.date_shamsi}','${slot}','${sh}')"` : ""}>شیفت ${sh} آزاد</div>`;
          } else if (item.kind === "blocked") {
            html += `<div class="shift-card shift-blocked">${esc(item.title)}</div>`;
          } else if (item.kind === "edu") {
            html += `<div class="shift-card shift-edu" ${canSched ? `onclick="delEdu(${item.id})"` : ""}>${esc(item.title)} ${canSched ? `<span style="float:left;">×</span>` : ""}</div>`;
          } else {
            const cls = item.program_type.includes("خصوصی") ? "shift-priv" : "shift-pub";
            html += `<div class="shift-card ${cls}" ${canSched ? `onclick="cycleAtt(${item.id},'${esc(item.attendance)}')"` : ""}><b>${esc(item.title)}</b><div style="font-size:10px;color:var(--muted);">${esc(item.program_type)} • ${esc(item.attendance)}</div></div>`;
          }
        }
        html += `</td>`;
      }
      html += `</tr>`;
    }
    document.getElementById("calTable").innerHTML = html + `</tbody>`;
  } catch (e) {
    showToast(String(e), true);
  }
}

function openEduModal(dateIso, dateShamsi, timeSlot, shift) {
  pendingEduSlot = { dateIso, dateShamsi, timeSlot, shift };
  document.getElementById("eduSlotLabel").textContent = `${dateShamsi} | ساعت ${timeSlot} | شیفت ${shift}`;
  document.getElementById("eduModal").classList.remove("hidden");
  document.getElementById("eName").focus();
}

function closeEduModal() {
  pendingEduSlot = null;
  document.getElementById("eduModal").classList.add("hidden");
}

async function submitEdu(btn) {
  if (!pendingEduSlot) return;
  await withBusy(btn, async () => {
    try {
      await invoke("add_edu_booking", {
        fullName: document.getElementById("eName").value,
        phone: document.getElementById("ePhone").value,
        dateIso: pendingEduSlot.dateIso,
        timeSlot: pendingEduSlot.timeSlot,
        shift: pendingEduSlot.shift,
        notes: document.getElementById("eNotes").value
      });
      document.getElementById("eName").value = "";
      document.getElementById("ePhone").value = "";
      document.getElementById("eNotes").value = "";
      closeEduModal();
      showToast("جلسه آموزش ثبت شد.");
      loadCalendar();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function delEdu(id) {
  if (!(await askConfirm("این رزرو آموزش حذف شود؟"))) return;
  try {
    await invoke("delete_edu_booking", { id });
    loadCalendar();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function cycleAtt(id, current) {
  const next = current === "ثبت‌نشده" ? "حاضر" : current === "حاضر" ? "غایب" : current === "غایب" ? "لغو" : "ثبت‌نشده";
  if (next === "لغو") {
    const ok = await askConfirm("این جلسه «لغو» شود؟ (با لغو شدن از جدول هفتگی برداشته می‌شود ولی در پرونده شاگرد باقی می‌ماند)");
    if (!ok) return;
  }
  await setAttendance(id, next);
}

// ---------------- پیش‌نمایش مشترک چیدمان ----------------
function renderPreviewHtml(preview) {
  let html = `<div class="preview-ok">${preview.planned.length} جلسه آماده چیدمان است:</div><div>`;
  html += preview.planned.map(p => `<span class="preview-chip mono">#${p.session_num} ${esc(p.weekday)} ${esc(p.date_shamsi)} (${esc(p.time_slot)} ش${p.shift})</span>`).join("");
  html += `</div>`;
  if (preview.skipped_holidays && preview.skipped_holidays.length) {
    html += `<div class="preview-warn">تعطیلات ردشده: ${preview.skipped_holidays.map(h => `${esc(h.date_shamsi)} (${esc(h.title)})`).join(" ، ")}</div>`;
  }
  if (preview.conflicts && preview.conflicts.length) {
    html += `<div class="preview-warn">تداخل‌های ردشده: ${preview.conflicts.map(c => `${esc(c.date_shamsi)}: ${esc(c.reason)}`).join(" | ")}</div>`;
  }
  return html;
}

function toggleCustomDays(selectId, wrapId) {
  const val = document.getElementById(selectId).value;
  document.getElementById(wrapId).classList.toggle("hidden", val !== "سفارشی");
}

// ---------------- شاگردان و آرشیو ----------------
function setStudentArchiveMode(isArch) {
  archiveMode = isArch;
  document.getElementById("pillActiveSt").classList.toggle("active", !isArch);
  document.getElementById("pillArchSt").classList.toggle("active", isArch);
  loadStudents();
}

function openStudentForm(st) {
  if (!currentUser || !currentUser.can_manage_students) return;
  editingStudentCode = st ? st.code : null;
  document.getElementById("stFormTitle").textContent = st
    ? `ویرایش مشخصات ${st.first_name} ${st.last_name} (${st.code})`
    : "ثبت شاگرد جدید و چیدمان خودکار جلسات";
  document.getElementById("sFirst").value = st ? st.first_name : "";
  document.getElementById("sLast").value = st ? st.last_name : "";

  const g = document.getElementById("sGender");
  const canMale = currentUser.is_superadmin || currentUser.male_access !== "none";
  const canFemale = currentUser.is_superadmin || currentUser.female_access !== "none";
  g.innerHTML = `${canMale ? `<option value="male">آقا</option>` : ""}${canFemale ? `<option value="female">خانم</option>` : ""}`;
  g.value = st ? st.gender : (canFemale && !canMale ? "female" : "male");
  g.disabled = !(canMale && canFemale);

  document.getElementById("sPhone").value = st ? st.phone : "";
  document.getElementById("sAge").value = st && st.age > 0 ? st.age : "";
  document.getElementById("sHeight").value = st && st.height_cm > 0 ? st.height_cm : "";
  document.getElementById("sBaseWeight").value = st && st.base_weight_kg > 0 ? st.base_weight_kg : "";
  document.getElementById("sProg").value = st ? st.program_type : (document.getElementById("sProg").options[0]?.value || "خصوصی");
  document.getElementById("sPattern").value = st ? st.pattern : "زوج";
  document.getElementById("sCustomDays").value = st ? (st.custom_days || "") : "";
  toggleCustomDays("sPattern", "sCustomWrap");
  document.getElementById("sTime").value = st ? st.default_time : (document.getElementById("sTime").options[0]?.value || "08:00");
  document.getElementById("sSessions").value = st ? st.cycle_sessions : 12;
  document.getElementById("sMed").value = st ? st.medical_notes : "";
  document.getElementById("sIncludeHolidays").checked = st ? !!st.include_holidays : false;
  document.getElementById("sStart").value = "";

  const finWrap = document.getElementById("sFinWrap");
  if (finWrap) {
    finWrap.classList.toggle("hidden", !!st || !moduleSettings.enable_finance);
    if (document.getElementById("sFinTotal")) document.getElementById("sFinTotal").value = "";
    if (document.getElementById("sFinDiscount")) document.getElementById("sFinDiscount").value = "0";
    if (document.getElementById("sFinPaid")) document.getElementById("sFinPaid").value = "";
  }

  document.getElementById("sStartWrap").classList.toggle("hidden", !!st);
  document.getElementById("sShiftWrap").classList.toggle("hidden", !!st);
  document.getElementById("btnPreviewNewSt").classList.toggle("hidden", !!st);
  document.getElementById("studentSchedulePreview").classList.add("hidden");
  document.getElementById("studentFormPanel").classList.remove("hidden");
  document.getElementById("sFirst").focus();
}

function closeStudentForm() {
  document.getElementById("studentFormPanel").classList.add("hidden");
}

async function previewNewStudentSchedule() {
  try {
    const preview = await invoke("preview_schedule", {
      studentCode: null,
      programType: document.getElementById("sProg").value,
      cycleSessions: parseInt(document.getElementById("sSessions").value || "12", 10),
      startDate: document.getElementById("sStart").value,
      defaultTime: document.getElementById("sTime").value,
      pattern: document.getElementById("sPattern").value,
      customDays: document.getElementById("sCustomDays").value,
      shiftPref: document.getElementById("sShiftPref").value,
      includeHolidays: document.getElementById("sIncludeHolidays").checked,
      excludeFutureOfStudent: false
    });
    const box = document.getElementById("studentSchedulePreview");
    box.innerHTML = renderPreviewHtml(preview);
    box.classList.remove("hidden");
  } catch (e) {
    showToast(String(e), true);
  }
}

async function submitStudentForm(btn) {
  const payload = {
    firstName: document.getElementById("sFirst").value,
    lastName: document.getElementById("sLast").value,
    gender: document.getElementById("sGender").value,
    phone: document.getElementById("sPhone").value,
    age: parseInt(document.getElementById("sAge").value || "0", 10),
    heightCm: parseFloat(document.getElementById("sHeight").value || "0"),
    baseWeightKg: parseFloat(document.getElementById("sBaseWeight").value || "0"),
    medicalNotes: document.getElementById("sMed").value,
    programType: document.getElementById("sProg").value,
    pattern: document.getElementById("sPattern").value,
    customDays: document.getElementById("sCustomDays").value,
    includeHolidays: document.getElementById("sIncludeHolidays").checked,
    defaultTime: document.getElementById("sTime").value,
    cycleSessions: parseInt(document.getElementById("sSessions").value || "12", 10)
  };
  await withBusy(btn, async () => {
    try {
      if (editingStudentCode) {
        await invoke("update_student", { code: editingStudentCode, ...payload });
        showToast("مشخصات شاگرد به‌روزرسانی شد.");
      } else {
        const newCode = await invoke("add_student", {
          ...payload,
          shiftPref: document.getElementById("sShiftPref").value,
          startDate: document.getElementById("sStart").value
        });
        const fTot = parseInt(document.getElementById("sFinTotal")?.value || "0", 10);
        const fPaid = parseInt(document.getElementById("sFinPaid")?.value || "0", 10);
        if (moduleSettings.enable_finance && (fTot > 0 || fPaid > 0)) {
          await invoke("add_tuition_payment", {
            studentCode: newCode,
            cycleNum: 1,
            totalAmount: fTot,
            discountAmount: parseInt(document.getElementById("sFinDiscount")?.value || "0", 10),
            paidAmount: fPaid,
            paymentMethod: document.getElementById("sFinMethod")?.value || "کارت‌خوان",
            paidDate: null,
            dueDate: null,
            notes: "شهریه اولیه ثبت‌نام"
          });
        }
        showToast(`شاگرد ${newCode} با موفقیت ثبت شد.`);
      }
      closeStudentForm();
      await loadStudents();
      if (selectedStudent) {
        const updated = allStudents.find(x => x.code === selectedStudent.code);
        if (updated) selectStudent(updated);
      }
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function toggleArchiveStudent() {
  if (!selectedStudent) return;
  const isArch = selectedStudent.status === "آرشیو";
  const promptText = isArch
    ? `پرونده ${selectedStudent.first_name} ${selectedStudent.last_name} از آرشیو بازیابی و فعال شود؟`
    : `پرونده ${selectedStudent.first_name} ${selectedStudent.last_name} به آرشیو منتقل شود؟ (تمام سوابق تمرینی و آنالیز حفظ می‌شود)`;
  if (!(await askConfirm(promptText))) return;
  try {
    const msg = await invoke("archive_student", { code: selectedStudent.code });
    showToast(msg);
    selectedStudent = null;
    document.getElementById("dossier").classList.add("hidden");
    document.getElementById("emptyState").classList.remove("hidden");
    loadStudents();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function deleteCurrentStudent() {
  if (!selectedStudent) return;
  if (!(await askConfirm(`هشدار: حذف کامل پرونده ${selectedStudent.first_name} ${selectedStudent.last_name} تمام جلسات، تمرینات و آنالیزهای او را پاک می‌کند. مطمئن هستید؟`))) return;
  try {
    await invoke("delete_student", { code: selectedStudent.code });
    selectedStudent = null;
    document.getElementById("dossier").classList.add("hidden");
    document.getElementById("emptyState").classList.remove("hidden");
    showToast("پرونده شاگرد به طور کامل حذف شد.");
    loadStudents();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function loadStudents() {
  try {
    allStudents = await invoke("list_students", { archived: archiveMode });
    if (selectedStudent && !allStudents.some(x => x.code === selectedStudent.code)) {
      selectedStudent = null;
      document.getElementById("dossier").classList.add("hidden");
      document.getElementById("emptyState").classList.remove("hidden");
    }
    renderStudentList();
  } catch (e) {
    showToast(String(e), true);
  }
}

function renderStudentList() {
  const q = (document.getElementById("studentSearch").value || "").trim().toLowerCase();
  const filtered = allStudents.filter(s =>
    `${s.first_name} ${s.last_name} ${s.code} ${s.phone}`.toLowerCase().includes(q)
  );
  const el = document.getElementById("studentList");
  el.innerHTML = "";
  if (!filtered.length) {
    el.innerHTML = `<div class='muted-sm'>${archiveMode ? "پرونده آرشیوشده‌ای وجود ندارد." : "شاگرد فعالی یافت نشد."}</div>`;
    return;
  }
  for (const s of filtered) {
    const div = document.createElement("div");
    div.className = "st-item" + (selectedStudent && selectedStudent.code === s.code ? " active" : "");
    div.onclick = () => selectStudent(s);
    const limTag = s.access_level !== "full" ? ` <span class="badge badge-edu">اطلاعات پایه</span>` : "";
    div.innerHTML = `
      <div style="font-weight:700;">${esc(s.first_name)} ${esc(s.last_name)} <span class="mono" style="font-size:11px;color:var(--gold-bright);">(${esc(s.code)})</span>${limTag}</div>
      <div class="muted-sm" style="font-size:11px;">${s.gender === "female" ? "خانم" : "آقا"} • ${esc(s.program_type)} • ${esc(s.pattern)} ${esc(s.default_time)} • ${s.status === "آرشیو" ? `آرشیو: ${esc(s.archived_at)}` : `باقی‌مانده: ${s.remaining}`}</div>
    `;
    el.appendChild(div);
  }
}

async function selectStudent(s) {
  selectedStudent = s;
  selectedPlanId = null;
  selectedPlanDayId = null;
  activeExerciseName = "";

  const isFull = s.access_level === "full";
  const canWorkouts = isFull && currentUser.can_manage_workouts;
  const canBody = isFull && currentUser.can_manage_body;
  const canExportBody = isFull && currentUser.can_export_reports;
  const canExportSched = currentUser.can_manage_schedule || currentUser.can_export_reports;

  document.getElementById("emptyState").classList.add("hidden");
  document.getElementById("dossier").classList.remove("hidden");
  document.getElementById("dName").textContent = `${s.first_name} ${s.last_name} (${s.code})`;
  document.getElementById("dMeta").textContent =
    `${s.gender === "female" ? "خانم" : "آقا"} | ${s.program_type} | ${s.pattern}${s.custom_days ? ` (${s.custom_days})` : ""} ساعت ${s.default_time} | تماس: ${s.phone || "—"} | جلسات انجام‌شده: ${s.attended_sessions} | باقی‌مانده دوره ${s.current_cycle}: ${s.remaining}`;

  const chips = [
    `سن: ${s.age > 0 ? s.age + " سال" : "—"}`,
    `قد: ${s.height_cm > 0 ? s.height_cm + " cm" : "—"}`,
    `وزن پایه: ${s.base_weight_kg > 0 ? s.base_weight_kg + " kg" : "—"}`,
    `دوره ${s.current_cycle} (${s.cycle_sessions} جلسه)`,
    s.include_holidays ? "ثبت در تعطیلات: مجاز" : "ثبت در تعطیلات: غیرمجاز"
  ];
  document.getElementById("dBaseStats").innerHTML = chips.map(c => `<span class="base-chip mono">${esc(c)}</span>`).join("");

  const accEl = document.getElementById("dAccessNotice");
  if (!isFull) {
    accEl.textContent = "دسترسی محدود (اطلاعات پایه و زمان‌بندی): مشخصات پایه، شماره تماس، تقویم و جلسات قابل مشاهده است؛ ترکیب بدنی، وزنه‌ها و برنامه‌های تمرینی مخفی هستند.";
    accEl.classList.remove("hidden");
  } else {
    accEl.classList.add("hidden");
  }

  const medEl = document.getElementById("dMedNote");
  if (s.medical_notes && s.medical_notes.trim()) {
    medEl.textContent = `ملاحظات پزشکی / آسیب‌دیدگی: ${s.medical_notes}`;
    medEl.classList.remove("hidden");
  } else {
    medEl.classList.add("hidden");
  }

  document.getElementById("btnExportA4").classList.toggle("hidden", !canExportBody);
  document.getElementById("btnExportSchedule").classList.toggle("hidden", !canExportSched);
  document.getElementById("btnRenewSt").classList.toggle("hidden", !currentUser.can_manage_schedule);
  document.getElementById("btnEditSt").classList.toggle("hidden", !currentUser.can_manage_students);
  document.getElementById("btnArchiveSt").classList.toggle("hidden", !currentUser.can_manage_students);
  document.getElementById("btnArchiveSt").textContent = s.status === "آرشیو" ? "بازیابی از آرشیو" : "آرشیو";
  document.getElementById("scheduleActionsGrid").classList.toggle("hidden", !currentUser.can_manage_schedule);

  document.getElementById("subBtnPlans").classList.toggle("hidden", !canWorkouts);
  document.getElementById("subBtnBody").classList.toggle("hidden", !canBody);

  document.getElementById("brPattern").value = s.pattern === "فرد" ? "فرد" : "زوج";
  document.getElementById("brTime").value = s.default_time || "08:00";
  document.getElementById("ssTime").value = s.default_time || "08:00";
  document.getElementById("freezePreviewBox").classList.add("hidden");
  document.getElementById("bulkPreviewBox").classList.add("hidden");

  applyPermissionsUI();
  renderStudentList();

  const tasks = [loadStudentSchedule()];
  if (canWorkouts) tasks.push(loadPlans(), loadWorkouts());
  else { currentPlans = []; currentWorkouts = []; }

  if (canBody) tasks.push(loadMetrics());
  else { currentMetrics = []; }

  await Promise.all(tasks);

  if (canWorkouts) switchDossierTab("plans");
  else if (canBody) switchDossierTab("body");
  else switchDossierTab("schedule");
}

// ---------------- تمدید دوره (مودال + پیش‌نمایش) ----------------
async function openRenewModalByCode(code) {
  try {
    const list = await invoke("list_students", { archived: false });
    const st = list.find(x => x.code === code);
    if (!st) return showToast("شاگرد پیدا نشد.", true);
    openRenewModal(st);
  } catch (e) {
    showToast(String(e), true);
  }
}

function openRenewModal(st) {
  if (!st) return;
  renewingStudent = st;
  document.getElementById("rnStudentName").textContent = `${st.first_name} ${st.last_name} (${st.code})`;
  document.getElementById("rnStart").value = "";
  document.getElementById("rnSessions").value = st.cycle_sessions || 12;
  document.getElementById("rnProg").value = st.program_type || "خصوصی";
  document.getElementById("rnPattern").value = st.pattern === "فرد" ? "فرد" : "زوج";
  document.getElementById("rnTime").value = st.default_time || "08:00";
  document.getElementById("rnShift").value = "auto";
  document.getElementById("rnIncludeHolidays").checked = !!st.include_holidays;
  document.getElementById("renewPreviewBox").classList.add("hidden");
  document.getElementById("renewModalBackdrop").classList.remove("hidden");
  document.getElementById("rnStart").focus();
}

function closeRenewModal() {
  renewingStudent = null;
  document.getElementById("renewModalBackdrop").classList.add("hidden");
}

async function previewRenewAction() {
  if (!renewingStudent) return;
  try {
    const preview = await invoke("preview_schedule", {
      studentCode: renewingStudent.code,
      programType: document.getElementById("rnProg").value,
      cycleSessions: parseInt(document.getElementById("rnSessions").value || "12", 10),
      startDate: document.getElementById("rnStart").value,
      defaultTime: document.getElementById("rnTime").value,
      pattern: document.getElementById("rnPattern").value,
      customDays: renewingStudent.custom_days || "",
      shiftPref: document.getElementById("rnShift").value,
      includeHolidays: document.getElementById("rnIncludeHolidays").checked,
      excludeFutureOfStudent: false
    });
    const box = document.getElementById("renewPreviewBox");
    box.innerHTML = renderPreviewHtml(preview);
    box.classList.remove("hidden");
  } catch (e) {
    showToast(String(e), true);
  }
}

async function confirmRenewAction(btn) {
  if (!renewingStudent) return;
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("renew_student", {
        code: renewingStudent.code,
        startDate: document.getElementById("rnStart").value || null,
        cycleSessions: parseInt(document.getElementById("rnSessions").value || "12", 10),
        programType: document.getElementById("rnProg").value,
        pattern: document.getElementById("rnPattern").value,
        defaultTime: document.getElementById("rnTime").value,
        shiftPref: document.getElementById("rnShift").value,
        includeHolidays: document.getElementById("rnIncludeHolidays").checked
      });
      closeRenewModal();
      showToast(msg);
      loadDashboard();
      await loadStudents();
      if (selectedStudent) {
        const updated = allStudents.find(x => x.code === selectedStudent.code);
        if (updated) selectStudent(updated);
      }
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- برنامه تمرینی (پلن ۱/۲/۳) و ثبت سریع ----------------
async function loadPlans() {
  if (!selectedStudent) return;
  try {
    currentPlans = await invoke("get_workout_plans", { studentCode: selectedStudent.code });
    if (!selectedPlanId || !currentPlans.some(p => p.id === selectedPlanId)) {
      const active = currentPlans.find(p => p.is_active) || currentPlans[0];
      selectedPlanId = active ? active.id : null;
    }
    renderPlansSection();
  } catch (e) {
    showToast(String(e), true);
  }
}

function getSelectedPlan() {
  return currentPlans.find(p => p.id === selectedPlanId) || null;
}

function renderPlansSection() {
  const plan = getSelectedPlan();
  const histEl = document.getElementById("planHistoryBar");
  const dayPillsEl = document.getElementById("planDayPills");
  const quickArea = document.getElementById("quickLogArea");
  document.getElementById("btnEditActivePlan").classList.toggle("hidden", !plan);

  if (!currentPlans.length) {
    histEl.classList.add("hidden");
    dayPillsEl.innerHTML = "";
    quickArea.innerHTML = `
      <div class="muted-sm" style="padding:18px 8px;text-align:center;">
        هنوز برنامه تمرینی (پلن ۱، ۲، ۳...) برای این شاگرد تعریف نشده است. روی دکمه <b>«+ ساخت برنامه جدید»</b> بزنید.
      </div>`;
    return;
  }

  histEl.classList.remove("hidden");
  histEl.innerHTML = `
    <span class="muted-sm">برنامه انتخابی:</span>
    <select style="width:auto;min-width:230px;padding:6px 10px;font-size:12px;" onchange="selectPlanById(Number(this.value))">
      ${currentPlans.map(p => `<option value="${p.id}" ${p.id === plan.id ? "selected" : ""}>${esc(p.title)} (${esc(p.created_at)})${p.is_active ? " — فعال" : " — قبلی"}</option>`).join("")}
    </select>
    ${!plan.is_active ? `<button class="btn btn-ghost btn-sm" onclick="activatePlan(${plan.id})">فعال کردن این برنامه</button>` : `<span class="badge badge-ok">برنامه فعال</span>`}
    <button class="btn btn-danger btn-sm" onclick="deletePlanAction(${plan.id})">حذف این برنامه</button>
    ${plan.notes ? `<span class="muted-sm" style="margin-right:auto;">هدف: ${esc(plan.notes)}</span>` : ""}
  `;

  if (!plan.days.length) {
    dayPillsEl.innerHTML = "";
    quickArea.innerHTML = `<div class="muted-sm">در این برنامه هنوز روزی تعریف نشده است.</div>`;
    return;
  }

  if (!selectedPlanDayId || !plan.days.some(d => d.id === selectedPlanDayId)) {
    selectedPlanDayId = plan.days[0].id;
  }

  dayPillsEl.innerHTML = plan.days
    .map(d => `<span class="pill ${d.id === selectedPlanDayId ? "active" : ""}" onclick="selectPlanDay(${d.id})">${esc(d.title)} (${d.exercises.length} حرکت)</span>`)
    .join("");

  const day = plan.days.find(d => d.id === selectedPlanDayId);
  if (!day || !day.exercises.length) {
    quickArea.innerHTML = `<div class="muted-sm">این پلن حرکتی ندارد.</div>`;
    return;
  }

  quickArea.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:end;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
      <div style="width:200px;">
        <label>تاریخ اجرای جلسه (شمسی، خالی = امروز)</label>
        <input id="qlDate" placeholder="1405/10/03" />
      </div>
      <div class="muted-sm" style="flex:1;">ست نهایی هر حرکت را یکبار وارد کنید؛ حرکاتی که وزنه خالی باشد ثبت نمی‌شوند (برای وزن بدن عدد 0 بگذارید).</div>
      <button class="btn" onclick="submitQuickLogBatch(this)">ثبت کل جلسه (${esc(day.title)})</button>
    </div>

    ${day.exercises.map((ex, idx) => {
      const defSets = ex.last_log ? ex.last_log.sets : ex.target_sets;
      const parsedReps = parseInt(ex.target_reps, 10) || 10;
      const defReps = ex.last_log ? ex.last_log.reps : parsedReps;
      const defWeight = ex.last_log ? ex.last_log.weight : "";
      const defRir = ex.last_log ? ex.last_log.rir_tag : "استاندارد";
      return `
        <div class="quick-log-row" data-ex="${esc(ex.exercise_name)}">
          <div>
            <div class="ex-name">${idx + 1}. ${esc(ex.exercise_name)}</div>
            <div class="ex-sub">هدف: ${ex.target_sets} ست × ${esc(ex.target_reps)} ${ex.notes ? `• ${esc(ex.notes)}` : ""}</div>
            <div class="ex-last mono">${ex.last_log ? `آخرین رکورد (${esc(ex.last_log.log_date)}): ${ex.last_log.sets}×${ex.last_log.reps} با ${ex.last_log.weight} kg` : "هنوز رکورد قبلی ثبت نشده"}</div>
          </div>
          <div><label>ست</label><input class="ql-sets mono" type="number" min="1" value="${defSets}" /></div>
          <div><label>تکرار</label><input class="ql-reps mono" type="number" min="1" value="${defReps}" /></div>
          <div><label>وزنه (kg)</label><input class="ql-weight mono" type="number" step="0.5" value="${defWeight}" placeholder="مثلاً 40" /></div>
          <div>
            <label>فشار</label>
            <select class="ql-rir">
              <option ${defRir === "راحت" ? "selected" : ""}>راحت</option>
              <option ${defRir === "استاندارد" ? "selected" : ""}>استاندارد</option>
              <option ${defRir === "نزدیک ناتوانی" ? "selected" : ""}>نزدیک ناتوانی</option>
              <option ${defRir === "درد/محدودیت" ? "selected" : ""}>درد/محدودیت</option>
            </select>
          </div>
        </div>`;
    }).join("")}
  `;
}

function selectPlanById(id) {
  selectedPlanId = id;
  selectedPlanDayId = null;
  renderPlansSection();
}

function selectPlanDay(dayId) {
  selectedPlanDayId = dayId;
  renderPlansSection();
}

async function activatePlan(planId) {
  if (!selectedStudent) return;
  try {
    await invoke("activate_workout_plan", { studentCode: selectedStudent.code, planId });
    showToast("برنامه انتخاب‌شده فعال شد.");
    loadPlans();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function deletePlanAction(planId) {
  if (!selectedStudent) return;
  if (!(await askConfirm("این برنامه تمرینی حذف شود؟ (رکوردهای تمرین ثبت‌شده قبلی محفوظ می‌مانند)"))) return;
  try {
    await invoke("delete_workout_plan", { studentCode: selectedStudent.code, planId });
    selectedPlanId = null;
    showToast("برنامه تمرینی حذف شد.");
    loadPlans();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function submitQuickLogBatch(btn) {
  if (!selectedStudent) return;
  const rows = document.querySelectorAll("#quickLogArea .quick-log-row");
  const entries = [];
  rows.forEach(r => {
    const wRaw = r.querySelector(".ql-weight").value.trim();
    if (wRaw === "") return;
    entries.push({
      exercise: r.getAttribute("data-ex"),
      sets: parseInt(r.querySelector(".ql-sets").value || "0", 10),
      reps: parseInt(r.querySelector(".ql-reps").value || "0", 10),
      weight: parseFloat(wRaw),
      rirTag: r.querySelector(".ql-rir").value,
      notes: ""
    });
  });
  if (!entries.length) {
    return showToast("حداقل برای یک حرکت عدد وزنه وارد کنید (برای وزن بدن 0 بگذارید).", true);
  }
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("add_workout_batch", {
        studentCode: selectedStudent.code,
        logDate: document.getElementById("qlDate").value || null,
        planId: selectedPlanId,
        planDayId: selectedPlanDayId,
        entries
      });
      showToast(msg);
      await Promise.all([loadPlans(), loadWorkouts()]);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- مودال سازنده / ویرایشگر برنامه تمرینی ----------------
function openPlanBuilder(makeNew) {
  if (!selectedStudent) return;
  const existing = getSelectedPlan();
  editingPlanState = {
    makeNew: makeNew || !existing,
    planId: !makeNew && existing ? existing.id : null
  };
  document.getElementById("planModalTitle").textContent = editingPlanState.makeNew
    ? "ساخت برنامه تمرینی جدید (برنامه قبلی در تاریخچه ذخیره می‌شود)"
    : `ویرایش برنامه: ${existing.title}`;

  document.getElementById("plTitle").value = editingPlanState.makeNew
    ? `برنامه تمرینی دوره ${selectedStudent.current_cycle}`
    : existing.title;
  document.getElementById("plNotes").value = editingPlanState.makeNew ? "" : existing.notes;

  const container = document.getElementById("planDaysContainer");
  container.innerHTML = "";

  if (!editingPlanState.makeNew && existing && existing.days.length) {
    existing.days.forEach(d => {
      addPlanDayRow(d.title, d.exercises.map(ex => ({
        name: ex.exercise_name,
        sets: ex.target_sets,
        reps: ex.target_reps,
        notes: ex.notes
      })));
    });
  } else {
    addPlanDayRow("پلن ۱", [
      { name: "", sets: 3, reps: "10", notes: "" },
      { name: "", sets: 3, reps: "10", notes: "" }
    ]);
  }
  document.getElementById("planModalBackdrop").classList.remove("hidden");
  document.getElementById("plTitle").focus();
}

function closePlanBuilder() {
  document.getElementById("planModalBackdrop").classList.add("hidden");
}

function addPlanDayRow(title = "", exercises = null) {
  const container = document.getElementById("planDaysContainer");
  const idx = container.children.length + 1;
  const dayDiv = document.createElement("div");
  dayDiv.className = "plan-day-box";
  dayDiv.innerHTML = `
    <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;">
      <input class="pb-day-title" value="${esc(title || `پلن ${idx}`)}" placeholder="نام روز / پلن (مثلاً پلن ۱ - پایین‌تنه)" style="font-weight:700;" />
      <button class="btn btn-ghost btn-sm" type="button" onclick="addPlanExerciseRow(this.closest('.plan-day-box'))">+ حرکت</button>
      <button class="btn btn-danger btn-sm" type="button" onclick="this.closest('.plan-day-box').remove()">حذف پلن</button>
    </div>
    <div class="pb-ex-list"></div>
  `;
  container.appendChild(dayDiv);
  const list = exercises && exercises.length ? exercises : [{ name: "", sets: 3, reps: "10", notes: "" }];
  list.forEach(ex => addPlanExerciseRow(dayDiv, ex));
}

function addPlanExerciseRow(dayBox, ex = null) {
  const list = dayBox.querySelector(".pb-ex-list");
  const row = document.createElement("div");
  row.className = "plan-ex-row";
  row.innerHTML = `
    <input class="pb-ex-name" list="exSuggestions" value="${esc(ex ? ex.name : "")}" placeholder="نام حرکت (مثلاً اسکوات، ددلیفت، لت)" />
    <input class="pb-ex-sets mono" type="number" min="1" value="${ex ? ex.sets : 3}" title="تعداد ست هدف" />
    <input class="pb-ex-reps mono" value="${esc(ex ? ex.reps : "10")}" placeholder="تکرار (مثلاً 8-12)" />
    <input class="pb-ex-notes" value="${esc(ex ? ex.notes : "")}" placeholder="توضیح کوتاه (اختیاری)" />
    <button class="btn btn-danger btn-sm" type="button" onclick="this.closest('.plan-ex-row').remove()">×</button>
  `;
  list.appendChild(row);
}

async function savePlanBuilder(btn) {
  if (!selectedStudent) return;
  const title = document.getElementById("plTitle").value.trim();
  const notes = document.getElementById("plNotes").value.trim();
  const dayBoxes = document.querySelectorAll("#planDaysContainer .plan-day-box");
  const days = [];
  dayBoxes.forEach(box => {
    const dtitle = box.querySelector(".pb-day-title").value.trim();
    const exercises = [];
    box.querySelectorAll(".plan-ex-row").forEach(r => {
      const name = r.querySelector(".pb-ex-name").value.trim();
      if (!name) return;
      exercises.push({
        exerciseName: name,
        targetSets: parseInt(r.querySelector(".pb-ex-sets").value || "3", 10),
        targetReps: r.querySelector(".pb-ex-reps").value.trim() || "10",
        notes: r.querySelector(".pb-ex-notes").value.trim()
      });
    });
    if (exercises.length) days.push({ title: dtitle, exercises });
  });

  if (!days.length) return showToast("حداقل یک پلن با یک حرکت وارد کنید.", true);
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("save_workout_plan", {
        studentCode: selectedStudent.code,
        planId: editingPlanState.planId,
        title,
        notes,
        makeNew: editingPlanState.makeNew,
        days
      });
      closePlanBuilder();
      showToast(msg);
      selectedPlanId = null;
      loadPlans();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- لاگ تمرین و نمودار حرکات تکراری ----------------
function calc1RM(weight, reps) {
  return reps <= 1 ? weight : weight * (1 + reps / 30);
}

async function saveSingleWorkout(btn) {
  if (!selectedStudent) return;
  await withBusy(btn, async () => {
    try {
      await invoke("add_workout_log", {
        studentCode: selectedStudent.code,
        logDate: document.getElementById("wDate").value || null,
        exercise: document.getElementById("wEx").value,
        sets: parseInt(document.getElementById("wSets").value || "0", 10),
        reps: parseInt(document.getElementById("wReps").value || "0", 10),
        weight: parseFloat(document.getElementById("wWeight").value || "0"),
        rirTag: document.getElementById("wRir").value
      });
      document.getElementById("wDate").value = "";
      showToast("تک‌حرکت ثبت شد.");
      await Promise.all([loadPlans(), loadWorkouts()]);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteWorkout(id) {
  if (!(await askConfirm("این رکورد تمرین حذف شود؟"))) return;
  try {
    await invoke("delete_workout_log", { id });
    await Promise.all([loadPlans(), loadWorkouts()]);
  } catch (e) {
    showToast(String(e), true);
  }
}

async function loadWorkouts() {
  if (!selectedStudent) return;
  try {
    currentWorkouts = await invoke("get_workout_logs", { studentCode: selectedStudent.code });

    const exCounts = {};
    currentWorkouts.forEach(w => { exCounts[w.exercise] = (exCounts[w.exercise] || 0) + 1; });
    const exList = Object.keys(exCounts).sort((a, b) => exCounts[b] - exCounts[a]);

    document.getElementById("exSuggestions").innerHTML = exList.map(e => `<option value="${esc(e)}">`).join("");
    if (!activeExerciseName || !exCounts[activeExerciseName]) activeExerciseName = exList[0] || "";

    document.getElementById("exercisePills").innerHTML = exList.length
      ? exList.map(e => `<span class="pill ${e === activeExerciseName ? "active" : ""}" onclick="selectExercise('${esc(e).replace(/'/g, "\\'")}')">${esc(e)} (${exCounts[e]})</span>`).join("")
      : "<span class='muted-sm'>هنوز حرکتی ثبت نشده است.</span>";

    renderExerciseChart();

    document.getElementById("workoutBody").innerHTML = currentWorkouts.length
      ? currentWorkouts.map(w => `
        <tr>
          <td class="mono">${esc(w.log_date)}</td>
          <td><b>${esc(w.exercise)}</b></td>
          <td class="mono">${w.sets}×${w.reps}</td>
          <td class="mono">${w.weight} kg</td>
          <td class="mono" style="color:var(--ok);">${calc1RM(w.weight, w.reps).toFixed(1)} kg</td>
          <td class="mono accent">${(w.sets * w.reps * w.weight).toFixed(0)}</td>
          <td>${esc(w.rir_tag)}</td>
          <td><button class="btn btn-danger btn-sm" onclick="deleteWorkout(${w.id})">×</button></td>
        </tr>`).join("")
      : "<tr><td colspan='8' style='text-align:center;color:var(--muted);'>رکورد تمرینی ثبت نشده است.</td></tr>";
  } catch (e) {
    showToast(String(e), true);
  }
}

function selectExercise(name) {
  activeExerciseName = name;
  loadWorkouts();
}

function buildSvgChart(points, seriesDefs, height = 215) {
  if (!points.length) return `<div class="muted-sm">داده کافی برای رسم نمودار ثبت نشده است.</div>`;
  const W = 680, H = height, padL = 48, padR = 24, padT = 28, padB = 34;
  const allVals = [];
  for (const s of seriesDefs) {
    for (const p of points) {
      if (typeof p[s.key] === "number" && !isNaN(p[s.key])) allVals.push(p[s.key]);
    }
  }
  let minV = Math.min(...allVals), maxV = Math.max(...allVals);
  if (minV === maxV) { minV -= 2; maxV += 2; }
  const margin = (maxV - minV) * 0.16;
  minV = Math.max(0, minV - margin);
  maxV = maxV + margin;

  const xAt = i => points.length === 1 ? (padL + W - padR) / 2 : padL + (i * (W - padL - padR)) / (points.length - 1);
  const yAt = v => padT + ((maxV - v) / (maxV - minV)) * (H - padT - padB);

  let gridLines = "";
  for (let i = 0; i <= 4; i++) {
    const val = minV + ((maxV - minV) * i) / 4;
    const y = yAt(val);
    gridLines += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.07)" stroke-dasharray="3,3" />
      <text x="${padL - 8}" y="${y + 4}" fill="#8A909E" font-size="10" text-anchor="end">${val.toFixed(1)}</text>`;
  }

  let paths = "";
  seriesDefs.forEach((s, si) => {
    const coords = points.map((p, i) => [xAt(i), yAt(p[s.key]), p[s.key]]);
    const dLine = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(" ");
    if (si === 0 && coords.length > 1) {
      const areaD = `${dLine} L${coords[coords.length - 1][0].toFixed(1)},${H - padB} L${coords[0][0].toFixed(1)},${H - padB} Z`;
      paths += `<path d="${areaD}" fill="${s.fill}" />`;
    }
    paths += `<path d="${dLine}" fill="none" stroke="${s.color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} />`;
    coords.forEach(c => {
      paths += `<circle cx="${c[0].toFixed(1)}" cy="${c[1].toFixed(1)}" r="4.2" fill="#090A0D" stroke="${s.color}" stroke-width="2.2" />`;
      paths += `<text x="${c[0].toFixed(1)}" y="${(c[1] - 9).toFixed(1)}" fill="${s.color}" font-size="10.5" font-weight="700" text-anchor="middle">${Number(c[2]).toFixed(1)}</text>`;
    });
  });

  const step = Math.max(1, Math.ceil(points.length / 7));
  let xLabels = "";
  points.forEach((p, i) => {
    if (i % step === 0 || i === points.length - 1) {
      xLabels += `<text x="${xAt(i).toFixed(1)}" y="${H - 10}" fill="#8A909E" font-size="10" text-anchor="middle">${esc(p.label)}</text>`;
    }
  });

  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:${H}px;overflow:visible;">${gridLines}${paths}${xLabels}</svg>`;
}

function renderExerciseChart() {
  const kpiEl = document.getElementById("exKpis");
  const box = document.getElementById("exerciseChartBox");
  if (!activeExerciseName) {
    kpiEl.innerHTML = "";
    box.innerHTML = `<div class="muted-sm">حرکتی برای نمایش نمودار وجود ندارد.</div>`;
    return;
  }
  const limit = parseInt(document.getElementById("exRangeFilter").value || "12", 10);
  const rows = currentWorkouts.filter(w => w.exercise === activeExerciseName).reverse().slice(-limit);
  if (!rows.length) return;

  const first = rows[0], last = rows[rows.length - 1];
  const first1RM = calc1RM(first.weight, first.reps);
  const last1RM = calc1RM(last.weight, last.reps);
  const maxW = Math.max(...rows.map(r => r.weight));
  const gainPct = first1RM > 0 ? (((last1RM - first1RM) / first1RM) * 100).toFixed(1) : "0.0";

  kpiEl.innerHTML = `
    <div class="stat-box"><div class="lbl">وزنه شروع (${esc(activeExerciseName)})</div><div class="val mono">${first.weight} kg</div><div class="sub">${first.sets}×${first.reps}</div></div>
    <div class="stat-box"><div class="lbl">آخرین وزنه</div><div class="val mono">${last.weight} kg</div><div class="sub">${last.sets}×${last.reps}</div></div>
    <div class="stat-box"><div class="lbl">بهترین رکورد (PR)</div><div class="val mono">${maxW} kg</div><div class="sub">1RM فعلی: ${last1RM.toFixed(1)} kg</div></div>
    <div class="stat-box"><div class="lbl">افزایش قدرت (1RM)</div><div class="val mono ${Number(gainPct) >= 0 ? "delta-good" : "delta-warn"}">${Number(gainPct) > 0 ? "+" : ""}${gainPct}%</div><div class="sub">${rows.length} جلسه بررسی‌شده</div></div>
  `;

  const pts = rows.map(r => ({
    label: r.log_date.slice(5),
    weight: r.weight,
    rm: Number(calc1RM(r.weight, r.reps).toFixed(1))
  }));
  box.innerHTML = buildSvgChart(pts, [
    { key: "weight", color: "#E6C797", fill: "rgba(230,199,151,0.12)" },
    { key: "rm", color: "#4DB68A", fill: "transparent", dash: "5,4" }
  ]);
}

// ---------------- بادی آنالیز ----------------
function setBodyMetricChart(key, el) {
  activeBodyChartKey = key;
  document.querySelectorAll("#bodyChartPills .pill").forEach(p => p.classList.remove("active"));
  if (el) el.classList.add("active");
  renderBodyDashboard();
}

async function saveMetric(btn) {
  if (!selectedStudent) return;
  await withBusy(btn, async () => {
    try {
      await invoke("add_body_metric", {
        studentCode: selectedStudent.code,
        recordedDate: document.getElementById("bDate").value || null,
        heightCm: parseFloat(document.getElementById("bHeight").value || "0"),
        weightKg: parseFloat(document.getElementById("bWeight").value || "0"),
        age: parseInt(document.getElementById("bAge").value || "0", 10),
        visceralFat: parseFloat(document.getElementById("bVisceral").value || "0"),
        waistCm: parseFloat(document.getElementById("bWaist").value || "0"),
        smmKg: parseFloat(document.getElementById("bSmm").value || "0"),
        pbfPercent: parseFloat(document.getElementById("bPbf").value || "0")
      });
      document.getElementById("bDate").value = "";
      await loadMetrics();
      showToast("آنالیز بدنی ثبت شد.");
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteMetric(id) {
  if (!(await askConfirm("این رکورد آنالیز بدنی حذف شود؟"))) return;
  try {
    await invoke("delete_body_metric", { id });
    loadMetrics();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function loadMetrics() {
  if (!selectedStudent) return;
  try {
    currentMetrics = await invoke("get_body_metrics", { studentCode: selectedStudent.code });
    renderBodyDashboard();
    document.getElementById("metricBody").innerHTML = currentMetrics.length
      ? currentMetrics.map(m => {
        const bmi = m.height_cm > 0 ? (m.weight_kg / Math.pow(m.height_cm / 100, 2)).toFixed(1) : "—";
        const whtr = m.height_cm > 0 ? (m.waist_cm / m.height_cm).toFixed(2) : "—";
        return `<tr>
          <td class="mono">${esc(m.recorded_date)}</td>
          <td class="mono">${m.weight_kg} kg</td>
          <td class="mono" style="color:var(--ok);">${m.smm_kg} kg</td>
          <td class="mono accent">${m.pbf_percent}%</td>
          <td class="mono">${m.visceral_fat}</td>
          <td class="mono">${m.waist_cm} cm</td>
          <td class="mono">${bmi}</td>
          <td class="mono">${whtr}</td>
          <td><button class="btn btn-danger btn-sm" onclick="deleteMetric(${m.id})">×</button></td>
        </tr>`;
      }).join("")
      : "<tr><td colspan='9' style='text-align:center;color:var(--muted);'>آنالیزی ثبت نشده است.</td></tr>";
  } catch (e) {
    showToast(String(e), true);
  }
}

function renderBodyDashboard() {
  const kpiEl = document.getElementById("bodyKpis");
  if (!currentMetrics.length) {
    kpiEl.innerHTML = "";
    document.getElementById("bodyChartBox").innerHTML = `<div class="muted-sm">برای نمایش نمودار، حداقل یک آنالیز بدنی ثبت کنید.</div>`;
    return;
  }
  const latest = currentMetrics[0];
  const first = currentMetrics[currentMetrics.length - 1];
  const fmtDelta = (v, unit, invertGood = false) => {
    const sign = v > 0 ? "+" : "";
    const cls = v === 0 ? "" : ((v > 0) !== invertGood ? "delta-good" : "delta-warn");
    return `<div class="sub mono ${cls}">${sign}${v.toFixed(1)} ${unit} از ابتدا</div>`;
  };
  const bmi = latest.height_cm > 0 ? (latest.weight_kg / Math.pow(latest.height_cm / 100, 2)).toFixed(1) : "—";
  const whtr = latest.height_cm > 0 ? (latest.waist_cm / latest.height_cm).toFixed(2) : "—";

  kpiEl.innerHTML = `
    <div class="stat-box"><div class="lbl">وزن فعلی</div><div class="val mono">${latest.weight_kg} kg</div>${fmtDelta(latest.weight_kg - first.weight_kg, "kg", true)}</div>
    <div class="stat-box"><div class="lbl">توده عضلانی (SMM)</div><div class="val mono">${latest.smm_kg} kg</div>${fmtDelta(latest.smm_kg - first.smm_kg, "kg", false)}</div>
    <div class="stat-box"><div class="lbl">درصد چربی (PBF)</div><div class="val mono">${latest.pbf_percent}%</div>${fmtDelta(latest.pbf_percent - first.pbf_percent, "%", true)}</div>
    <div class="stat-box"><div class="lbl">BMI / WHtR</div><div class="val mono">${bmi} / ${whtr}</div><div class="sub">قد: ${latest.height_cm}cm • سن: ${latest.age}</div></div>
  `;

  const asc = [...currentMetrics].reverse().map(m => ({
    label: m.recorded_date.slice(5),
    val: m[activeBodyChartKey]
  }));
  const colorMap = {
    weight_kg: { color: "#E6C797", fill: "rgba(230,199,151,0.12)" },
    smm_kg: { color: "#4DB68A", fill: "rgba(77,182,138,0.12)" },
    pbf_percent: { color: "#E06C68", fill: "rgba(224,108,104,0.12)" },
    waist_cm: { color: "#6CA0E0", fill: "rgba(108,160,224,0.12)" },
    visceral_fat: { color: "#D68CE0", fill: "rgba(214,140,224,0.12)" }
  };
  document.getElementById("bodyChartBox").innerHTML = buildSvgChart(asc, [{ key: "val", ...colorMap[activeBodyChartKey] }]);
}

// ---------------- جلسات، فریز، جابه‌جایی گروهی و تک‌جلسه ----------------
async function loadStudentSchedule() {
  if (!selectedStudent) return;
  try {
    currentSchedule = await invoke("get_student_schedule", { code: selectedStudent.code });
    const canSched = currentUser && currentUser.can_manage_schedule;
    document.getElementById("studentSessionsBody").innerHTML = currentSchedule.sessions.length
      ? currentSchedule.sessions.map(s => {
        const badgeCls = s.attendance === "حاضر" ? "badge-ok" : s.attendance === "غایب" ? "badge-warn" : s.attendance === "لغو" ? "badge-muted" : "badge-gold";
        return `<tr>
          <td class="mono">دوره ${s.cycle_num}</td>
          <td class="mono">#${s.session_num}</td>
          <td class="mono">${esc(s.date_shamsi)}</td>
          <td>${esc(s.weekday)}</td>
          <td class="mono">${esc(s.time_slot)}</td>
          <td class="mono">شیفت ${s.shift}</td>
          <td><span class="badge ${badgeCls}">${esc(s.attendance)}</span></td>
          <td class="row-actions">
            ${canSched ? `
              <button class="btn btn-ghost btn-sm" onclick="setAttendance(${s.id},'حاضر')">حاضر</button>
              <button class="btn btn-ghost btn-sm" onclick="setAttendance(${s.id},'غایب')">غایب</button>
              <button class="btn btn-ghost btn-sm" onclick="setAttendance(${s.id},'لغو')">لغو</button>
              <button class="btn btn-danger btn-sm" onclick="deleteSessionAction(${s.id})">×</button>
            ` : "—"}
          </td>
        </tr>`;
      }).join("")
      : "<tr><td colspan='8' style='text-align:center;color:var(--muted);'>جلسه‌ای ثبت نشده است.</td></tr>";

    document.getElementById("freezeHistoryBody").innerHTML = currentSchedule.freezes.length
      ? currentSchedule.freezes.map(f => `
        <tr>
          <td class="mono">${esc(f.start_date_shamsi)}</td>
          <td class="mono">${esc(f.end_date_shamsi)}</td>
          <td class="mono">${f.freeze_days} روز</td>
          <td class="mono">${f.shifted_sessions} جلسه</td>
          <td>${esc(f.reason || "—")}</td>
          <td class="mono">${esc(f.created_at)}</td>
        </tr>`).join("")
      : "<tr><td colspan='6' style='text-align:center;color:var(--muted);'>سابقه فریزی ثبت نشده است.</td></tr>";
  } catch (e) {
    showToast(String(e), true);
  }
}

async function deleteSessionAction(sessionId) {
  if (!(await askConfirm("این جلسه به طور کامل حذف شود؟"))) return;
  try {
    await invoke("delete_session", { sessionId });
    showToast("جلسه حذف شد.");
    loadStudentSchedule();
    loadStudents();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function previewFreezeAction() {
  if (!selectedStudent) return;
  try {
    const res = await invoke("preview_freeze", {
      code: selectedStudent.code,
      startDate: document.getElementById("frStart").value,
      freezeDays: parseInt(document.getElementById("frDays").value || "7", 10)
    });
    const box = document.getElementById("freezePreviewBox");
    box.innerHTML = `
      <div class="preview-ok">${res.affected_count} جلسه به بعد از ${esc(res.resume_date_shamsi)} منتقل می‌شود:</div>
      <div>${res.changes.map(c => `<span class="preview-chip mono">${esc(c.old_date_shamsi)} ← ${esc(c.new_weekday)} ${esc(c.new_date_shamsi)} (ش${c.shift})</span>`).join("")}</div>
      ${res.skipped_holidays.length ? `<div class="preview-warn">تعطیلات ردشده: ${res.skipped_holidays.map(h => esc(h.date_shamsi)).join(" ، ")}</div>` : ""}
      ${res.conflicts.length ? `<div class="preview-warn">تداخل‌ها: ${res.conflicts.map(c => `${esc(c.date_shamsi)} (${esc(c.reason)})`).join(" | ")}</div>` : ""}
    `;
    box.classList.remove("hidden");
  } catch (e) {
    showToast(String(e), true);
  }
}

async function applyFreezeAction(btn) {
  if (!selectedStudent) return;
  if (!(await askConfirm("فریز اعمال شود و جلسات آینده جابه‌جا شوند؟"))) return;
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("apply_freeze", {
        code: selectedStudent.code,
        startDate: document.getElementById("frStart").value,
        freezeDays: parseInt(document.getElementById("frDays").value || "7", 10),
        reason: document.getElementById("frReason").value
      });
      document.getElementById("freezePreviewBox").classList.add("hidden");
      document.getElementById("frReason").value = "";
      showToast(msg);
      loadStudentSchedule();
      loadStudents();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function previewBulkReschedule() {
  if (!selectedStudent) return;
  const futureCount = currentSchedule.sessions.filter(s => s.cycle_num === selectedStudent.current_cycle && s.attendance !== "لغو" && !s.is_past).length;
  if (!futureCount) return showToast("جلسه آینده‌ای برای جابه‌جایی وجود ندارد.", true);
  try {
    const preview = await invoke("preview_schedule", {
      studentCode: selectedStudent.code,
      programType: selectedStudent.program_type,
      cycleSessions: futureCount,
      startDate: document.getElementById("brStart").value,
      defaultTime: document.getElementById("brTime").value,
      pattern: document.getElementById("brPattern").value,
      customDays: selectedStudent.custom_days || "",
      shiftPref: document.getElementById("brShift").value,
      includeHolidays: !!selectedStudent.include_holidays,
      excludeFutureOfStudent: true
    });
    const box = document.getElementById("bulkPreviewBox");
    box.innerHTML = renderPreviewHtml(preview);
    box.classList.remove("hidden");
  } catch (e) {
    showToast(String(e), true);
  }
}

async function applyBulkReschedule(btn) {
  if (!selectedStudent) return;
  if (!(await askConfirm("تمام جلسات آینده دوره جاری به ساعت و الگوی جدید منتقل شوند؟"))) return;
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("bulk_reschedule", {
        code: selectedStudent.code,
        startDate: document.getElementById("brStart").value,
        pattern: document.getElementById("brPattern").value,
        defaultTime: document.getElementById("brTime").value,
        shiftPref: document.getElementById("brShift").value
      });
      document.getElementById("bulkPreviewBox").classList.add("hidden");
      showToast(msg);
      await loadStudents();
      const updated = allStudents.find(x => x.code === selectedStudent.code);
      if (updated) selectStudent(updated);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function addSingleSessionAction(btn) {
  if (!selectedStudent) return;
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("add_single_session", {
        studentCode: selectedStudent.code,
        dateShamsi: document.getElementById("ssDate").value,
        timeSlot: document.getElementById("ssTime").value,
        shiftPref: document.getElementById("ssShift").value
      });
      document.getElementById("ssDate").value = "";
      showToast(msg);
      loadStudentSchedule();
      loadStudents();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- مدیریت تعطیلات ----------------
async function loadHolidays() {
  try {
    allHolidays = await invoke("list_holidays");
    renderHolidays();
  } catch (e) {
    showToast(String(e), true);
  }
}

function filterHolidays(year, el) {
  activeHolidayFilter = year;
  document.querySelectorAll("#tab-holidays .pill").forEach(p => p.classList.remove("active"));
  if (el) el.classList.add("active");
  renderHolidays();
}

function renderHolidays() {
  const rows = activeHolidayFilter === "all"
    ? allHolidays
    : allHolidays.filter(h => h.date_shamsi.startsWith(activeHolidayFilter));
  const canHol = hasHolidayAccess();
  document.getElementById("holidaysBody").innerHTML = rows.length
    ? rows.map(h => `
      <tr>
        <td class="mono"><b>${esc(h.date_shamsi)}</b></td>
        <td>${esc(h.title)}</td>
        <td>${h.sessions_count > 0 ? `<span class="badge badge-warn">${h.sessions_count} جلسه ثبت‌شده</span>` : `<span class="badge badge-muted">بدون جلسه</span>`}</td>
        ${canHol ? `<td><button class="btn btn-danger btn-sm" onclick="deleteHolidayAction('${esc(h.date_iso)}')">×</button></td>` : ""}
      </tr>`).join("")
    : "<tr><td colspan='4' style='text-align:center;color:var(--muted);'>تعطیلی ثبت نشده است.</td></tr>";
}

async function addHolidayAction(btn) {
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("add_holiday", {
        dateShamsi: document.getElementById("hDate").value,
        title: document.getElementById("hTitle").value
      });
      document.getElementById("hDate").value = "";
      document.getElementById("hTitle").value = "";
      showToast(msg);
      loadHolidays();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteHolidayAction(dateIso) {
  if (!(await askConfirm("این تعطیلی از تقویم حذف شود؟"))) return;
  try {
    await invoke("delete_holiday", { dateIso });
    showToast("تعطیلی حذف شد.");
    loadHolidays();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function resetHolidaysAction(btn) {
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("reset_default_holidays");
      showToast(msg);
      loadHolidays();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- مدیریت کاربران و دسترسی‌ها (RBAC) ----------------
function accBadge(label, val) {
  if (val === "full") return `<span class="badge badge-ok">${label}: کامل</span>`;
  if (val === "basic") return `<span class="badge badge-edu">${label}: پایه</span>`;
  return `<span class="badge badge-muted">${label}: مخفی</span>`;
}

async function loadUsers() {
  if (!hasSystemAccess()) return;
  try {
    allUsers = await invoke("list_users");
    const el = document.getElementById("usersList");
    el.innerHTML = allUsers.map(u => `
      <div class="user-card ${u.is_active ? "" : "inactive"}">
        <div>
          <div style="font-weight:800;font-size:14px;">
            ${esc(u.display_name)}
            <span class="mono muted-sm">(@${esc(u.username)})</span>
            ${u.is_superadmin ? `<span class="badge badge-gold">مدیر اصلی</span>` : ""}
            ${!u.is_active ? `<span class="badge badge-warn">غیرفعال</span>` : ""}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
            ${accBadge("آقایان", u.male_access)}
            ${accBadge("بانوان", u.female_access)}
            ${u.can_manage_students ? `<span class="badge badge-muted">مدیریت شاگردان</span>` : ""}
            ${u.can_manage_schedule ? `<span class="badge badge-muted">زمان‌بندی و فریز</span>` : ""}
            ${u.can_manage_body ? `<span class="badge badge-muted">بادی آنالیز</span>` : ""}
            ${u.can_manage_workouts ? `<span class="badge badge-muted">برنامه تمرین</span>` : ""}
            ${u.can_export_reports ? `<span class="badge badge-muted">گزارش A4</span>` : ""}
            ${u.can_manage_holidays ? `<span class="badge badge-muted">تعطیلات</span>` : ""}
            ${u.can_manage_system ? `<span class="badge badge-gold">مدیریت سیستم</span>` : ""}
          </div>
        </div>
        <div class="row-actions">
          <button class="btn btn-ghost btn-sm" onclick="openUserModalById(${u.id})">ویرایش / تغییر رمز</button>
          ${!u.is_superadmin && u.id !== currentUser.id ? `<button class="btn btn-danger btn-sm" onclick="deleteUserAction(${u.id},'${esc(u.display_name).replace(/'/g, "\\'")}')">حذف</button>` : ""}
        </div>
      </div>
    `).join("");
  } catch (e) {
    showToast(String(e), true);
  }
}

function openUserModalById(id) {
  const u = allUsers.find(x => x.id === id);
  if (u) openUserModal(u);
}

function openUserModal(u) {
  editingUserId = u ? u.id : null;
  document.getElementById("userModalTitle").textContent = u
    ? `ویرایش کاربر: ${u.display_name}`
    : "افزودن کاربر / مربی جدید";

  const uName = document.getElementById("uUsername");
  uName.value = u ? u.username : "";
  uName.disabled = !!(u && u.is_superadmin);

  document.getElementById("uDisplayName").value = u ? u.display_name : "";
  document.getElementById("uPassword").value = "";
  document.getElementById("uActive").checked = u ? !!u.is_active : true;
  document.getElementById("uActive").disabled = !!(u && u.is_superadmin);

  document.getElementById("uMaleAccess").value = u ? u.male_access : "basic";
  document.getElementById("uFemaleAccess").value = u ? u.female_access : "full";
  document.getElementById("uCanStudents").checked = u ? !!u.can_manage_students : true;
  document.getElementById("uCanSchedule").checked = u ? !!u.can_manage_schedule : true;
  document.getElementById("uCanBody").checked = u ? !!u.can_manage_body : true;
  document.getElementById("uCanWorkouts").checked = u ? !!u.can_manage_workouts : true;
  document.getElementById("uCanReports").checked = u ? !!u.can_export_reports : true;
  document.getElementById("uCanHolidays").checked = u ? !!u.can_manage_holidays : false;
  document.getElementById("uCanSystem").checked = u ? !!u.can_manage_system : false;

  document.getElementById("userPermsWrap").classList.toggle("hidden", !!(u && u.is_superadmin));
  document.getElementById("userModalBackdrop").classList.remove("hidden");
  document.getElementById("uDisplayName").focus();
}

function closeUserModal() {
  editingUserId = null;
  document.getElementById("userModalBackdrop").classList.add("hidden");
}

async function saveUserModal(btn) {
  const input = {
    id: editingUserId,
    username: document.getElementById("uUsername").value,
    displayName: document.getElementById("uDisplayName").value,
    password: document.getElementById("uPassword").value || null,
    isActive: document.getElementById("uActive").checked,
    maleAccess: document.getElementById("uMaleAccess").value,
    femaleAccess: document.getElementById("uFemaleAccess").value,
    canManageStudents: document.getElementById("uCanStudents").checked,
    canManageSchedule: document.getElementById("uCanSchedule").checked,
    canManageBody: document.getElementById("uCanBody").checked,
    canManageWorkouts: document.getElementById("uCanWorkouts").checked,
    canExportReports: document.getElementById("uCanReports").checked,
    canManageHolidays: document.getElementById("uCanHolidays").checked,
    canManageSystem: document.getElementById("uCanSystem").checked
  };
  await withBusy(btn, async () => {
    try {
      const msg = await invoke("save_user", { input });
      closeUserModal();
      showToast(msg);
      loadUsers();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteUserAction(userId, displayName) {
  if (!(await askConfirm(`حساب کاربری «${displayName}» حذف شود؟`))) return;
  try {
    await invoke("delete_user", { userId });
    showToast("کاربر حذف شد.");
    loadUsers();
  } catch (e) {
    showToast(String(e), true);
  }
}

// ---------------- بکاپ، ایمپورت اکسل و گزارش وقایع ----------------
async function loadBackups() {
  if (!hasSystemAccess()) return;
  try {
    const list = await invoke("list_backups");
    document.getElementById("backupDirInfo").textContent = list.length ? `مسیر: ${list[0].backup_dir}` : "";
    document.getElementById("backupList").innerHTML = list.length
      ? list.map(b => `
        <div class="st-item" style="display:flex;justify-content:space-between;align-items:center;cursor:default;">
          <div>
            <div class="mono" style="font-weight:700;font-size:12px;">${esc(b.filename)}</div>
            <div class="muted-sm" style="font-size:11px;">${b.size_kb} KB</div>
          </div>
          <button class="btn btn-ghost btn-sm" onclick="restoreBkp('${esc(b.filename)}')">بازیابی</button>
        </div>`).join("")
      : "<div class='muted-sm'>بکاپی وجود ندارد.</div>";
  } catch (e) {
    showToast(String(e), true);
  }
}

async function loadAuditLogs() {
  if (!hasSystemAccess()) return;
  try {
    const rows = await invoke("get_audit_logs");
    document.getElementById("auditBody").innerHTML = rows.length
      ? rows.map(a => `
        <tr>
          <td class="mono">${esc(a.created_at)}</td>
          <td><b>${esc(a.actor_name)}</b></td>
          <td><span class="badge badge-gold">${esc(a.action)}</span></td>
          <td class="mono">${esc(a.target || "—")}</td>
          <td class="muted-sm">${esc(a.details || "—")}</td>
        </tr>`).join("")
      : "<tr><td colspan='5' style='text-align:center;color:var(--muted);'>رویدادی ثبت نشده است.</td></tr>";
  } catch (e) {
    showToast(String(e), true);
  }
}

async function manualBackup(btn) {
  await withBusy(btn, async () => {
    try {
      const fname = await invoke("create_backup", { prefix: "manual" });
      showToast(`بکاپ یکپارچه با موفقیت ذخیره شد: ${fname}`);
      loadBackups();
      loadAuditLogs();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function restoreBkp(filename) {
  if (!(await askConfirm(`دیتابیس به نسخه ${filename} بازیابی شود؟ (قبل از بازیابی یک بکاپ امنیتی گرفته می‌شود)`))) return;
  try {
    const msg = await invoke("restore_backup", { filename });
    showToast(msg);
    loadDashboard();
    loadStudents();
    loadBackups();
    loadAuditLogs();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function uploadExcel(btn) {
  const input = document.getElementById("excelFileInput");
  if (!input.files || !input.files[0]) return showToast("لطفاً ابتدا فایل اکسل را انتخاب کنید.", true);
  await withBusy(btn, async () => {
    try {
      const buf = await input.files[0].arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const msg = await invoke("import_excel_bytes", { bytes });
      input.value = "";
      showToast(msg);
      loadBackups();
      loadAuditLogs();
      loadStudents();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- خروجی‌های گزارش A4 (بادی آنالیز + خلاصه جلسات) ----------------
async function exportProReport(btn) {
  if (!selectedStudent) return;
  if (typeof window.buildArmanA4Report !== "function") {
    return showToast("فایل report.js لود نشده است.", true);
  }
  await withBusy(btn, async () => {
    try {
      const todayShamsi = await invoke("get_today_jalali");
      const html = await window.buildArmanA4Report({
        student: selectedStudent,
        metrics: currentMetrics,
        workouts: currentWorkouts,
        plans: currentPlans,
        schedule: currentSchedule,
        todayShamsi
      });
      const fname = `GymStudio_BodyReport_${selectedStudent.code}.html`;
      const savedPath = await invoke("save_and_open_report", {
        studentCode: selectedStudent.code,
        reportKind: "body",
        fileName: fname,
        htmlContent: html
      });
      showToast(`گزارش بادی آنالیز A4 ساخته و باز شد: ${savedPath}`);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function exportScheduleReport(btn) {
  if (!selectedStudent) return;
  if (typeof window.buildArmanScheduleReport !== "function") {
    return showToast("فایل report.js لود نشده است.", true);
  }
  await withBusy(btn, async () => {
    try {
      const todayShamsi = await invoke("get_today_jalali");
      const html = await window.buildArmanScheduleReport({
        student: selectedStudent,
        schedule: currentSchedule,
        todayShamsi
      });
      const fname = `GymStudio_Schedule_${selectedStudent.code}.html`;
      const savedPath = await invoke("save_and_open_report", {
        studentCode: selectedStudent.code,
        reportKind: "schedule",
        fileName: fname,
        htmlContent: html
      });
      showToast(`گزارش خلاصه جلسات A4 ساخته و باز شد: ${savedPath}`);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- بررسی ضدتقلب ساعت (آنلاین NTP + آفلاین) ----------------
async function checkClockStatus(manual = false) {
  const badge = document.getElementById("clockBadge");
  const banner = document.getElementById("clockAlertBanner");
  const alertText = document.getElementById("clockAlertText");
  if (badge && manual) badge.textContent = "در حال بررسی ساعت...";

  try {
    const res = await invoke("check_clock_status");
    if (res.ok) {
      if (banner) banner.classList.add("hidden");
      if (badge) {
        badge.className = "badge badge-ok mono";
        badge.textContent = res.source === "online" ? "ساعت تأییدشده (آنلاین)" : "ساعت معتبر (آفلاین)";
      }
      if (manual) showToast(res.message);
    } else {
      if (alertText) alertText.textContent = res.message;
      if (banner) banner.classList.remove("hidden");
      if (badge) {
        badge.className = "badge badge-warn mono";
        badge.textContent = "اختلاف / دستکاری ساعت!";
      }
      showToast(res.message, true);
    }
  } catch (e) {
    if (manual) showToast(String(e), true);
  }
}

// ---------------- گزارش مدیریتی باشگاه (A4 / PDF) ----------------
function openMgmtReportModal() {
  if (!currentUser || (!currentUser.is_superadmin && !currentUser.can_export_reports && !currentUser.can_manage_schedule)) {
    return showToast("شما مجوز دریافت گزارش مدیریتی را ندارید.", true);
  }
  document.getElementById("mgmtReportModalBackdrop").classList.remove("hidden");
}

function closeMgmtReportModal() {
  document.getElementById("mgmtReportModalBackdrop").classList.add("hidden");
}

async function generateMgmtReport(btn) {
  if (typeof window.buildArmanManagementReport !== "function") {
    return showToast("قالب گزارش مدیریتی در report.js هنوز اضافه نشده است.", true);
  }
  const options = {
    weekOffset: parseInt(document.getElementById("mrWeekOffset").value || "0", 10),
    theme: document.getElementById("mrTheme").value || "color",
    includeKpi: document.getElementById("mrIncKpi").checked,
    includeCapacity: document.getElementById("mrIncCapacity").checked,
    includeStudents: document.getElementById("mrIncStudents").checked,
    hideNames: document.getElementById("mrHideNames").checked
  };
  if (!options.includeKpi && !options.includeCapacity && !options.includeStudents) {
    return showToast("لطفاً حداقل یک بخش از گزارش را انتخاب کنید.", true);
  }

  await withBusy(btn, async () => {
    try {
      const data = await invoke("get_management_report_data", { weekOffset: options.weekOffset });
      const html = window.buildArmanManagementReport(data, options);
      const tag = options.weekOffset === 0 ? "ThisWeek" : "NextWeek";
      const fname = `GymStudio_Management_${tag}.html`;
      const savedPath = await invoke("save_and_open_management_report", {
        fileName: fname,
        htmlContent: html
      });
      closeMgmtReportModal();
      showToast(`گزارش مدیریتی A4 ساخته و باز شد: ${savedPath}`);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

// ---------------- سوییچ ماژول‌ها و ماژول مالی / شهریه ----------------
function applyModuleVisibility() {
  const showFin = !!moduleSettings.enable_finance;
  const showExp = showFin && !!moduleSettings.enable_expenses;

  document.querySelectorAll(".finance-only").forEach((el) => {
    if (el.tagName === "SECTION" || el.id === "sub-finance") {
      if (!showFin) el.classList.add("hidden");
    } else if (el.id === "sFinWrap") {
      el.classList.toggle("hidden", !showFin || !!editingStudentCode);
    } else {
      el.classList.toggle("hidden", !showFin);
    }
  });

  document.querySelectorAll(".expenses-only").forEach((el) => {
    el.classList.toggle("hidden", !showExp);
  });

  const chkFin = document.getElementById("modEnableFinance");
  const chkExp = document.getElementById("modEnableExpenses");
  if (chkFin) chkFin.checked = showFin;
  if (chkExp) {
    chkExp.disabled = !showFin;
    chkExp.checked = showExp;
  }

  const finTab = document.getElementById("tab-finance");
  if (!showFin && finTab && !finTab.classList.contains("hidden")) {
    switchTab("dash");
  }
}

async function loadModuleSettings() {
  try {
    moduleSettings = await invoke("get_module_settings");
    applyModuleVisibility();
  } catch (e) {
    console.error(e);
  }
}

async function saveModuleSettingsAction(btn) {
  const enableFinance = !!document.getElementById("modEnableFinance")?.checked;
  const enableExpenses = !!document.getElementById("modEnableExpenses")?.checked;
  await withBusy(btn, async () => {
    try {
      moduleSettings = await invoke("update_module_settings", {
        enableFinance,
        enableExpenses
      });
      applyModuleVisibility();
      showToast("تنظیمات ماژول‌ها ذخیره و بلافاصله اعمال شد.");
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function loadFinanceTab() {
  if (!moduleSettings.enable_finance) return;
  const monthPrefix = (document.getElementById("finMonthFilter")?.value || "").trim();
  try {
    if (!allStudents.length) {
      allStudents = await invoke("list_students", { archived: false });
    }
    const sel = document.getElementById("finStudentSelect");
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = allStudents
        .map((s) => `<option value="${esc(s.code)}">${esc(s.first_name)} ${esc(s.last_name)} (${esc(s.code)})</option>`)
        .join("");
      if (prev) sel.value = prev;
    }

    const data = await invoke("get_finance_summary", { monthPrefix: monthPrefix || null });
    document.getElementById("finIncome").textContent = fmtToman(data.total_income);
    document.getElementById("finDebt").textContent = fmtToman(data.total_debt);
    document.getElementById("finDebtorsCount").textContent = `${data.debtors_count} مورد بدهکار`;
    document.getElementById("finExpenses").textContent = fmtToman(data.total_expenses);
    document.getElementById("finProfit").textContent = fmtToman(data.net_profit);
    document.getElementById("finMethodStrip").innerHTML =
      `تفکیک دریافتی‌ها — کارت‌خوان: <b class="mono">${fmtToman(data.pos_total)}</b> | کارت‌به‌کارت: <b class="mono">${fmtToman(data.card_transfer_total)}</b> | نقدی: <b class="mono">${fmtToman(data.cash_total)}</b> تومان`;

    const dBody = document.getElementById("finDebtorsBody");
    dBody.innerHTML = data.debtors.length
      ? data.debtors
          .map(
            (d) => `
          <tr>
            <td><b>${esc(d.student_name)}</b> <span class="muted-sm mono">(${esc(d.student_code)})</span></td>
            <td class="mono" style="color:#ff9b98;font-weight:700;">${fmtToman(d.remaining_amount)}</td>
            <td class="mono">${esc(d.due_date || "—")}</td>
            <td><button class="btn btn-sm" onclick="openInstallmentModal(${d.id}, '${esc(d.student_name).replace(/'/g, "")}', ${d.remaining_amount})">ثبت قسط</button></td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted-sm" style="text-align:center;padding:12px;">هیچ بدهکار فعالی وجود ندارد.</td></tr>`;

    const pBody = document.getElementById("finPaymentsBody");
    pBody.innerHTML = data.payments.length
      ? data.payments
          .map(
            (p) => `
          <tr>
            <td class="mono">${esc(p.paid_date)}</td>
            <td><b>${esc(p.student_name)}</b></td>
            <td class="mono">دوره ${p.cycle_num}</td>
            <td class="mono">${fmtToman(p.total_amount)}</td>
            <td class="mono" style="color:var(--ok);">${fmtToman(p.paid_amount)}</td>
            <td class="mono" style="color:${p.remaining_amount > 0 ? "#ff9b98" : "var(--muted)"};">${fmtToman(p.remaining_amount)}</td>
            <td>${esc(p.payment_method)}</td>
            <td>
              ${p.remaining_amount > 0 ? `<button class="btn btn-ghost btn-sm" onclick="openInstallmentModal(${p.id}, '${esc(p.student_name).replace(/'/g, "")}', ${p.remaining_amount})">قسط</button>` : ""}
              ${hasSystemAccess() ? `<button class="btn btn-danger btn-sm" onclick="deleteTuitionPaymentAction(${p.id})">×</button>` : ""}
            </td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="8" class="muted-sm" style="text-align:center;padding:12px;">پرداختی ثبت نشده است.</td></tr>`;

    const eBody = document.getElementById("finExpensesBody");
    if (eBody) {
      eBody.innerHTML = data.expenses.length
        ? data.expenses
            .map(
              (e) => `
            <tr>
              <td class="mono">${esc(e.expense_date)}</td>
              <td><b>${esc(e.title)}</b></td>
              <td>${esc(e.category)}</td>
              <td class="mono">${fmtToman(e.amount)}</td>
              <td>${esc(e.payment_method)}</td>
              <td><button class="btn btn-danger btn-sm" onclick="deleteGymExpenseAction(${e.id})">×</button></td>
            </tr>`
            )
            .join("")
        : `<tr><td colspan="6" class="muted-sm" style="text-align:center;padding:12px;">هزینه‌ای ثبت نشده است.</td></tr>`;
    }
  } catch (e) {
    showToast(String(e), true);
  }
}

async function loadStudentFinance(code) {
  if (!moduleSettings.enable_finance || !code) return;
  try {
    const rows = await invoke("get_student_tuition", { studentCode: code });
    const tbody = document.getElementById("studentFinanceBody");
    if (!tbody) return;
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `
          <tr>
            <td class="mono">دوره ${r.cycle_num}</td>
            <td class="mono">${esc(r.paid_date)}</td>
            <td class="mono">${fmtToman(r.total_amount)}</td>
            <td class="mono">${fmtToman(r.discount_amount)}</td>
            <td class="mono" style="color:var(--ok);">${fmtToman(r.paid_amount)}</td>
            <td class="mono" style="color:${r.remaining_amount > 0 ? "#ff9b98" : "var(--muted)"};">${fmtToman(r.remaining_amount)}</td>
            <td>${esc(r.payment_method)}</td>
            <td>
              ${r.remaining_amount > 0 ? `<button class="btn btn-sm" onclick="openInstallmentModal(${r.id}, '${esc(r.student_name).replace(/'/g, "")}', ${r.remaining_amount})">تسویه</button>` : `<span class="badge badge-ok">تسویه</span>`}
            </td>
          </tr>`
          )
          .join("")
      : `<tr><td colspan="8" class="muted-sm" style="text-align:center;padding:12px;">سابقه شهریه‌ای برای این شاگرد ثبت نشده است.</td></tr>`;
  } catch (e) {
    showToast(String(e), true);
  }
}

async function submitTuitionPayment(btn, fromDossier) {
  const studentCode = fromDossier
    ? selectedStudent?.code
    : document.getElementById("finStudentSelect")?.value;
  if (!studentCode) return showToast("شاگرد انتخاب نشده است.", true);

  const p = fromDossier ? "stFin" : "fin";
  const totalAmount = parseInt(document.getElementById(p + "Total").value || "0", 10);
  const discountAmount = parseInt(document.getElementById(p + "Discount").value || "0", 10);
  const paidAmount = parseInt(document.getElementById(p + "Paid").value || "0", 10);
  const paymentMethod = document.getElementById(p + "Method").value;
  const paidDate = document.getElementById(p + "Date").value.trim() || null;
  const dueDate = document.getElementById(p + "Due").value.trim() || null;
  const notes = document.getElementById(p + "Notes").value.trim() || null;

  if (totalAmount <= 0 && paidAmount <= 0) {
    return showToast("لطفاً مبلغ شهریه را وارد کنید.", true);
  }

  await withBusy(btn, async () => {
    try {
      const msg = await invoke("add_tuition_payment", {
        studentCode,
        cycleNum: null,
        totalAmount,
        discountAmount,
        paidAmount,
        paymentMethod,
        paidDate,
        dueDate,
        notes
      });
      showToast(msg);
      document.getElementById(p + "Total").value = "";
      document.getElementById(p + "Discount").value = "0";
      document.getElementById(p + "Paid").value = "";
      document.getElementById(p + "Notes").value = "";
      if (fromDossier) await loadStudentFinance(studentCode);
      else await loadFinanceTab();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

function openInstallmentModal(id, name, remaining) {
  activeInstallmentId = id;
  document.getElementById("instStudentLabel").textContent = `شاگرد: ${name} — مانده فعلی: ${fmtToman(remaining)} تومان`;
  document.getElementById("instAmount").value = remaining;
  document.getElementById("installmentModalBackdrop").classList.remove("hidden");
}

function closeInstallmentModal() {
  activeInstallmentId = null;
  document.getElementById("installmentModalBackdrop").classList.add("hidden");
}

async function confirmInstallmentAction(btn) {
  if (!activeInstallmentId) return;
  const addAmount = parseInt(document.getElementById("instAmount").value || "0", 10);
  const paymentMethod = document.getElementById("instMethod").value;
  if (addAmount <= 0) return showToast("مبلغ پرداختی معتبر نیست.", true);

  await withBusy(btn, async () => {
    try {
      const msg = await invoke("pay_tuition_installment", {
        paymentId: activeInstallmentId,
        addAmount,
        paymentMethod
      });
      closeInstallmentModal();
      showToast(msg);
      await loadFinanceTab();
      if (selectedStudent) await loadStudentFinance(selectedStudent.code);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteTuitionPaymentAction(id) {
  const ok = await askConfirm("این رکورد شهریه به طور کامل حذف شود؟");
  if (!ok) return;
  try {
    await invoke("delete_tuition_payment", { id });
    showToast("رکورد شهریه حذف شد.");
    await loadFinanceTab();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function submitGymExpense(btn) {
  const title = document.getElementById("expTitle").value.trim();
  const category = document.getElementById("expCat").value;
  const amount = parseInt(document.getElementById("expAmount").value || "0", 10);
  const expenseDate = document.getElementById("expDate").value.trim() || null;
  const paymentMethod = document.getElementById("expMethod").value;
  const notes = document.getElementById("expNotes").value.trim() || null;
  if (!title || amount <= 0) return showToast("عنوان و مبلغ هزینه الزامی است.", true);

  await withBusy(btn, async () => {
    try {
      const msg = await invoke("add_gym_expense", {
        title, category, amount, expenseDate, paymentMethod, notes
      });
      showToast(msg);
      document.getElementById("expTitle").value = "";
      document.getElementById("expAmount").value = "";
      document.getElementById("expNotes").value = "";
      await loadFinanceTab();
    } catch (e) {
      showToast(String(e), true);
    }
  });
}

async function deleteGymExpenseAction(id) {
  const ok = await askConfirm("این رکورد هزینه حذف شود؟");
  if (!ok) return;
  try {
    await invoke("delete_gym_expense", { id });
    showToast("هزینه حذف شد.");
    await loadFinanceTab();
  } catch (e) {
    showToast(String(e), true);
  }
}

async function exportFinanceReport(btn) {
  if (typeof window.buildArmanFinanceReport !== "function") {
    return showToast("قالب گزارش مالی A4 در report.js یافت نشد.", true);
  }
  const monthPrefix = (document.getElementById("finMonthFilter")?.value || "").trim();
  await withBusy(btn, async () => {
    try {
      const data = await invoke("get_finance_summary", { monthPrefix: monthPrefix || null });
      const html = window.buildArmanFinanceReport(data, {
        monthPrefix,
        includeExpenses: !!moduleSettings.enable_expenses
      });
      const savedPath = await invoke("save_and_open_management_report", {
        fileName: "GymStudio_Finance_Report.html",
        htmlContent: html
      });
      showToast(`گزارش مالی A4 ساخته و باز شد: ${savedPath}`);
    } catch (e) {
      showToast(String(e), true);
    }
  });
}