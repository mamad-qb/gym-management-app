#![allow(non_snake_case)]

mod db;
mod models;

use calamine::{open_workbook_auto_from_rs, Reader};
use chrono::{Duration, Local, NaiveDate};
use db::*;
use models::*;
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration as StdDuration, Instant};
use tauri::{Manager, State, WindowEvent};

struct FailedLoginState {
    count: u32,
    locked_until: Option<Instant>,
}

struct AppState {
    db: Mutex<Connection>,
    current_user: Mutex<Option<UserSession>>,
    login_guard: Mutex<FailedLoginState>,
}

// ---------------- کنترل دسترسی در هسته Rust ----------------
fn require_user(state: &State<AppState>) -> std::result::Result<UserSession, String> {
    state
        .current_user
        .lock()
        .map_err(|_| "خطای نشست".to_string())?
        .clone()
        .ok_or_else(|| "لطفاً ابتدا وارد سامانه شوید.".to_string())
}

fn require_system(user: &UserSession) -> std::result::Result<(), String> {
    if user.is_superadmin || user.can_manage_system {
        Ok(())
    } else {
        Err("این بخش فقط برای مدیریت سیستم مجاز است.".into())
    }
}

fn get_student_gender(conn: &Connection, code: &str) -> std::result::Result<String, String> {
    conn.query_row("SELECT gender FROM students WHERE code = ?1", [code], |r| r.get(0))
        .map_err(|_| "شاگرد پیدا نشد.".to_string())
}

fn ensure_student_basic(conn: &Connection, user: &UserSession, code: &str) -> std::result::Result<String, String> {
    let gender = get_student_gender(conn, code)?;
    if !user.can_see_gender(&gender) {
        return Err("دسترسی به پرونده این شاگرد مجاز نیست.".into());
    }
    Ok(gender)
}

fn ensure_student_full(conn: &Connection, user: &UserSession, code: &str) -> std::result::Result<String, String> {
    let gender = get_student_gender(conn, code)?;
    if !user.has_full_gender(&gender) {
        return Err("دسترسی شما به پرونده این شاگرد محدود به اطلاعات پایه و زمان‌بندی است.".into());
    }
    Ok(gender)
}

fn build_gender_sql(user: &UserSession, alias: &str) -> String {
    let prefix = if alias.is_empty() {
        String::new()
    } else {
        format!("{}.", alias)
    };
    let see_m = user.can_see_gender("male");
    let see_f = user.can_see_gender("female");
    match (see_m, see_f) {
        (true, true) => String::new(),
        (true, false) => format!(" AND {}gender = 'male' ", prefix),
        (false, true) => format!(" AND {}gender = 'female' ", prefix),
        (false, false) => " AND 1 = 0 ".to_string(),
    }
}

fn validate_access_level(val: &str) -> std::result::Result<String, String> {
    match val.trim() {
        "none" | "basic" | "full" => Ok(val.trim().to_string()),
        _ => Err("سطح دسترسی جنسیت معتبر نیست.".into()),
    }
}

fn role_summary_label(is_super: bool, male_acc: &str, female_acc: &str) -> String {
    if is_super {
        return "مدیریت و مربی اصلی".into();
    }
    let m = match male_acc {
        "full" => "آقایان: کامل",
        "basic" => "آقایان: پایه",
        _ => "آقایان: عدم نمایش",
    };
    let f = match female_acc {
        "full" => "بانوان: کامل",
        "basic" => "بانوان: پایه",
        _ => "بانوان: عدم نمایش",
    };
    format!("{} • {}", f, m)
}

// ---------------- احراز هویت، ساعت سیستم و مدیریت کاربران ----------------
#[tauri::command]
fn get_today_jalali() -> String {
    today_jalali_str()
}

#[tauri::command]
fn check_clock_status(state: State<AppState>) -> std::result::Result<ClockStatus, String> {
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    Ok(verify_and_update_clock(&conn))
}

#[tauri::command]
fn list_login_users(state: State<AppState>) -> std::result::Result<Vec<LoginUserOption>, String> {
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let mut stmt = conn
        .prepare("SELECT username, display_name, is_superadmin, male_access, female_access FROM users WHERE is_active = 1 ORDER BY is_superadmin DESC, id ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let is_super: i32 = r.get(2)?;
            let m: String = r.get(3)?;
            let f: String = r.get(4)?;
            Ok(LoginUserOption {
                username: r.get(0)?,
                display_name: r.get(1)?,
                role_label: role_summary_label(is_super == 1, &m, &f),
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

#[tauri::command]
fn login(username: String, password: String, state: State<AppState>) -> std::result::Result<UserSession, String> {
    {
        let mut guard = state.login_guard.lock().map_err(|_| "Guard lock error")?;
        if let Some(until) = guard.locked_until {
            let now = Instant::now();
            if now < until {
                let rem = (until - now).as_secs() + 1;
                return Err(format!("تلاش ناموفق زیاد؛ لطفاً {} ثانیه صبر کنید.", rem));
            } else {
                guard.locked_until = None;
                guard.count = 0;
            }
        }
    }

    let uname = username.trim().to_lowercase();
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let row = conn.query_row(
        "SELECT id, username, display_name, password_hash, is_superadmin, is_active,
                male_access, female_access, can_manage_students, can_manage_schedule,
                can_manage_body, can_manage_workouts, can_export_reports,
                can_manage_holidays, can_manage_system
         FROM users WHERE LOWER(username) = ?1",
        [&uname],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i32>(4)? == 1,
                r.get::<_, i32>(5)? == 1,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, i32>(8)? == 1,
                r.get::<_, i32>(9)? == 1,
                r.get::<_, i32>(10)? == 1,
                r.get::<_, i32>(11)? == 1,
                r.get::<_, i32>(12)? == 1,
                r.get::<_, i32>(13)? == 1,
                r.get::<_, i32>(14)? == 1,
            ))
        },
    );

    let auth_ok = match row {
        Ok(u) if u.5 && verify_pin(&password, &u.3) => Some(UserSession {
            id: u.0,
            username: u.1,
            display_name: u.2,
            is_superadmin: u.4,
            male_access: if u.4 { "full".into() } else { u.6 },
            female_access: if u.4 { "full".into() } else { u.7 },
            can_manage_students: u.4 || u.8,
            can_manage_schedule: u.4 || u.9,
            can_manage_body: u.4 || u.10,
            can_manage_workouts: u.4 || u.11,
            can_export_reports: u.4 || u.12,
            can_manage_holidays: u.4 || u.13,
            can_manage_system: u.4 || u.14,
        }),
        _ => None,
    };

    if let Some(session) = auth_ok {
        if let Ok(mut guard) = state.login_guard.lock() {
            guard.count = 0;
            guard.locked_until = None;
        }
        log_audit(&conn, &session.display_name, "ورود به سامانه", &session.username, "");
        *state.current_user.lock().map_err(|_| "Session lock error")? = Some(session.clone());
        Ok(session)
    } else {
        if let Ok(mut guard) = state.login_guard.lock() {
            guard.count += 1;
            if guard.count >= 5 {
                guard.locked_until = Some(Instant::now() + StdDuration::from_secs(30));
                guard.count = 0;
                return Err("۵ تلاش ناموفق؛ ورود به مدت ۳۰ ثانیه قفل شد.".into());
            }
        }
        Err("نام کاربری یا رمز عبور اشتباه است.".into())
    }
}

#[tauri::command]
fn logout(state: State<AppState>) -> std::result::Result<(), String> {
    *state.current_user.lock().map_err(|_| "Session lock error")? = None;
    Ok(())
}

#[tauri::command]
fn list_users(state: State<AppState>) -> std::result::Result<Vec<UserDto>, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, username, display_name, is_superadmin, is_active, male_access, female_access,
                    can_manage_students, can_manage_schedule, can_manage_body, can_manage_workouts,
                    can_export_reports, can_manage_holidays, can_manage_system, created_at
             FROM users ORDER BY is_superadmin DESC, id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(UserDto {
                id: r.get(0)?,
                username: r.get(1)?,
                display_name: r.get(2)?,
                is_superadmin: r.get::<_, i32>(3)? == 1,
                is_active: r.get::<_, i32>(4)? == 1,
                male_access: r.get(5)?,
                female_access: r.get(6)?,
                can_manage_students: r.get::<_, i32>(7)? == 1,
                can_manage_schedule: r.get::<_, i32>(8)? == 1,
                can_manage_body: r.get::<_, i32>(9)? == 1,
                can_manage_workouts: r.get::<_, i32>(10)? == 1,
                can_export_reports: r.get::<_, i32>(11)? == 1,
                can_manage_holidays: r.get::<_, i32>(12)? == 1,
                can_manage_system: r.get::<_, i32>(13)? == 1,
                created_at: r.get(14)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

#[tauri::command]
fn save_user(input: UserInput, state: State<AppState>) -> std::result::Result<String, String> {
    let actor = require_user(&state)?;
    require_system(&actor)?;

    let uname = input.username.trim().to_lowercase();
    let dname = input.displayName.trim().to_string();
    if uname.len() < 3 || dname.is_empty() {
        return Err("نام کاربری (حداقل ۳ حرف) و نام نمایشی الزامی است.".into());
    }
    let m_acc = validate_access_level(&input.maleAccess)?;
    let f_acc = validate_access_level(&input.femaleAccess)?;
    let pw_opt = input.password.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    if let Some(p) = pw_opt {
        if p.len() < 4 {
            return Err("رمز عبور باید حداقل ۴ کاراکتر باشد.".into());
        }
    }

    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    if let Some(uid) = input.id {
        let is_target_super: bool = conn
            .query_row("SELECT is_superadmin FROM users WHERE id=?1", [uid], |r| r.get::<_, i32>(0))
            .map_err(|_| "کاربر پیدا نشد.")?
            == 1;

        if is_target_super {
            if !actor.is_superadmin {
                return Err("فقط مدیر اصلی می‌تواند حساب مدیر اصلی را ویرایش کند.".into());
            }
            if let Some(p) = pw_opt {
                conn.execute(
                    "UPDATE users SET display_name=?1, password_hash=?2 WHERE id=?3",
                    params![dname, hash_pin(p), uid],
                )
                .map_err(|e| e.to_string())?;
            } else {
                conn.execute("UPDATE users SET display_name=?1 WHERE id=?2", params![dname, uid])
                    .map_err(|e| e.to_string())?;
            }
            log_audit(&conn, &actor.display_name, "ویرایش مدیر اصلی", &uname, if pw_opt.is_some() { "تغییر رمز و مشخصات" } else { "تغییر نام نمایشی" });
            return Ok("اطلاعات مدیر اصلی به‌روزرسانی شد.".into());
        }

        if let Some(p) = pw_opt {
            conn.execute(
                "UPDATE users SET username=?1, display_name=?2, password_hash=?3, is_active=?4,
                 male_access=?5, female_access=?6, can_manage_students=?7, can_manage_schedule=?8,
                 can_manage_body=?9, can_manage_workouts=?10, can_export_reports=?11,
                 can_manage_holidays=?12, can_manage_system=?13 WHERE id=?14",
                params![
                    uname, dname, hash_pin(p), input.isActive as i32,
                    m_acc, f_acc, input.canManageStudents as i32, input.canManageSchedule as i32,
                    input.canManageBody as i32, input.canManageWorkouts as i32, input.canExportReports as i32,
                    input.canManageHolidays as i32, input.canManageSystem as i32, uid
                ],
            )
            .map_err(|e| format!("خطا در ذخیره کاربر (نام کاربری تکراری؟): {}", e))?;
        } else {
            conn.execute(
                "UPDATE users SET username=?1, display_name=?2, is_active=?3,
                 male_access=?4, female_access=?5, can_manage_students=?6, can_manage_schedule=?7,
                 can_manage_body=?8, can_manage_workouts=?9, can_export_reports=?10,
                 can_manage_holidays=?11, can_manage_system=?12 WHERE id=?13",
                params![
                    uname, dname, input.isActive as i32,
                    m_acc, f_acc, input.canManageStudents as i32, input.canManageSchedule as i32,
                    input.canManageBody as i32, input.canManageWorkouts as i32, input.canExportReports as i32,
                    input.canManageHolidays as i32, input.canManageSystem as i32, uid
                ],
            )
            .map_err(|e| format!("خطا در ذخیره کاربر (نام کاربری تکراری؟): {}", e))?;
        }

        log_audit(
            &conn,
            &actor.display_name,
            "ویرایش دسترسی کاربر",
            &uname,
            &format!("آقایان: {} | بانوان: {} | فعال: {}", m_acc, f_acc, if input.isActive { "بله" } else { "خیر" }),
        );
        Ok(format!("دسترسی‌های «{}» ذخیره شد.", dname))
    } else {
        let p = pw_opt.ok_or_else(|| "برای کاربر جدید وارد کردن رمز عبور الزامی است.".to_string())?;
        let today = today_jalali_str();
        conn.execute(
            "INSERT INTO users (username, display_name, password_hash, is_superadmin, is_active,
             male_access, female_access, can_manage_students, can_manage_schedule, can_manage_body,
             can_manage_workouts, can_export_reports, can_manage_holidays, can_manage_system, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                uname, dname, hash_pin(p), input.isActive as i32,
                m_acc, f_acc, input.canManageStudents as i32, input.canManageSchedule as i32,
                input.canManageBody as i32, input.canManageWorkouts as i32, input.canExportReports as i32,
                input.canManageHolidays as i32, input.canManageSystem as i32, today
            ],
        )
        .map_err(|e| format!("خطا در ساخت کاربر (احتمالاً نام کاربری تکراری است): {}", e))?;

        log_audit(&conn, &actor.display_name, "ایجاد کاربر جدید", &uname, &format!("آقایان: {} | بانوان: {}", m_acc, f_acc));
        Ok(format!("حساب کاربری «{}» با موفقیت ایجاد شد.", dname))
    }
}

#[tauri::command]
fn delete_user(userId: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let actor = require_user(&state)?;
    require_system(&actor)?;
    if actor.id == userId {
        return Err("نمی‌توانید حساب فعال خودتان را حذف کنید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let (uname, is_super): (String, i32) = conn
        .query_row("SELECT username, is_superadmin FROM users WHERE id=?1", [userId], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|_| "کاربر پیدا نشد.")?;
    if is_super == 1 {
        return Err("حذف مدیر اصلی امکان‌پذیر نیست.".into());
    }
    conn.execute("DELETE FROM users WHERE id=?1", [userId])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &actor.display_name, "حذف کاربر", &uname, "");
    Ok(())
}

#[tauri::command]
fn get_audit_logs(state: State<AppState>) -> std::result::Result<Vec<AuditLogDto>, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let mut stmt = conn
        .prepare("SELECT id, actor_name, action, target, details, created_at FROM audit_log ORDER BY id DESC LIMIT 120")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(AuditLogDto {
                id: r.get(0)?,
                actor_name: r.get(1)?,
                action: r.get(2)?,
                target: r.get(3)?,
                details: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

// ---------------- داشبورد و تقویم (داینامیک) ----------------
#[tauri::command]
fn get_dashboard(state: State<AppState>) -> std::result::Result<DashboardResponse, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let today = Local::now().date_naive();
    let t_iso = today.format("%Y-%m-%d").to_string();
    let wd = persian_weekday(today);
    let sw = today - Duration::days(wd as i64);
    let ew = sw + Duration::days(5);
    let sw_iso = sw.format("%Y-%m-%d").to_string();
    let ew_iso = ew.format("%Y-%m-%d").to_string();

    let gender_filter = build_gender_sql(&user, "st");

    let q_today = format!(
        "SELECT s.id, st.first_name || ' ' || st.last_name, s.student_code, st.program_type, s.attendance, st.phone, s.time_slot
         FROM sessions s JOIN students st ON st.code = s.student_code
         WHERE s.date_iso = ?1 AND s.attendance != 'لغو' {} ORDER BY s.time_slot ASC, s.shift ASC",
        gender_filter
    );
    let mut stmt = conn.prepare(&q_today).map_err(|e| e.to_string())?;
    let today_sessions: Vec<CalendarItem> = stmt
        .query_map([&t_iso], |r| {
            Ok(CalendarItem {
                kind: "session".into(),
                id: r.get(0)?,
                title: r.get(1)?,
                student_code: r.get(2)?,
                program_type: r.get(3)?,
                attendance: r.get(4)?,
                phone: r.get(5)?,
                notes: r.get(6)?,
                is_past: false,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut estmt = conn
        .prepare("SELECT id, full_name, phone, time_slot, notes FROM edu_bookings WHERE date_iso = ?1 ORDER BY time_slot ASC")
        .map_err(|e| e.to_string())?;
    let today_edu: Vec<CalendarItem> = estmt
        .query_map([&t_iso], |r| {
            Ok(CalendarItem {
                kind: "edu".into(),
                id: r.get(0)?,
                title: r.get(1)?,
                student_code: "".into(),
                program_type: "آموزش".into(),
                attendance: "".into(),
                phone: r.get(2)?,
                notes: format!("{} {}", r.get::<_, String>(3)?, r.get::<_, String>(4)?),
                is_past: false,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let week_tr: i64 = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM sessions s JOIN students st ON st.code = s.student_code
                 WHERE s.date_iso BETWEEN ?1 AND ?2 AND s.attendance != 'لغو' {}",
                gender_filter
            ),
            params![sw_iso, ew_iso],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let week_edu: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM edu_bookings WHERE date_iso BETWEEN ?1 AND ?2",
            params![sw_iso, ew_iso],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let q_st = format!(
        "SELECT st.code, st.first_name || ' ' || st.last_name, st.phone, st.current_cycle,
                COALESCE(SUM(CASE WHEN s.attendance != 'لغو' AND s.date_iso >= ?1 THEN 1 ELSE 0 END), 0) AS rem,
                MAX(CASE WHEN s.attendance != 'لغو' THEN s.date_iso END) AS last_iso,
                MAX(CASE WHEN s.attendance != 'لغو' THEN s.date_shamsi END) AS last_sh
         FROM students st
         LEFT JOIN sessions s ON s.student_code = st.code AND s.cycle_num = st.current_cycle
         WHERE st.status = 'فعال' {}
         GROUP BY st.code
         ORDER BY st.first_name ASC",
        gender_filter
    );
    let mut st_stmt = conn.prepare(&q_st).map_err(|e| e.to_string())?;
    let active_rows: Vec<(String, String, String, i32, i64, Option<String>, Option<String>)> = st_stmt
        .query_map([&t_iso], |r| {
            Ok((
                r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut renewals_week = Vec::new();
    let mut overdue_renewals = Vec::new();
    let mut last_two = Vec::new();

    for (code, full_name, phone, cyc, rem, last_iso, last_sh) in &active_rows {
        let item = RenewalItem {
            code: code.clone(),
            full_name: full_name.clone(),
            phone: phone.clone(),
            last_session: last_sh.clone().unwrap_or_else(|| "—".into()),
            remaining: *rem,
            cycle: *cyc,
        };
        if *rem == 0 {
            if let Some(d_iso) = last_iso {
                if *d_iso >= sw_iso && *d_iso <= ew_iso {
                    renewals_week.push(item);
                } else {
                    overdue_renewals.push(item);
                }
            } else {
                overdue_renewals.push(item);
            }
        } else if *rem <= 2 {
            last_two.push(item);
        }
    }

    Ok(DashboardResponse {
        today_shamsi: date_to_jalali_str(today),
        today_weekday: WEEKDAYS_FA[wd].into(),
        week_range: format!("{} تا {}", date_to_jalali_str(sw), date_to_jalali_str(ew)),
        active_students: active_rows.len(),
        week_total: week_tr + week_edu,
        week_edu,
        today_sessions,
        today_edu,
        renewals_week,
        overdue_renewals,
        last_two,
    })
}

#[tauri::command]
fn get_calendar_week(offset: i32, state: State<AppState>) -> std::result::Result<CalendarWeekResponse, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let studio_cfg = load_studio_config(&conn);
    let max_cap = studio_cfg.max_capacity.clamp(1, 20);

    let today = Local::now().date_naive();
    let t_iso = today.format("%Y-%m-%d").to_string();
    let wd = persian_weekday(today);
    let sw = today - Duration::days(wd as i64) + Duration::days((offset * 7) as i64);

    let mut days = Vec::new();
    for i in 0..6 {
        let d = sw + Duration::days(i);
        let d_iso = d.format("%Y-%m-%d").to_string();
        let hol: String = conn
            .query_row("SELECT title FROM holidays WHERE date_iso=?1", [&d_iso], |r| r.get(0))
            .unwrap_or_default();
        days.push(CalendarDay {
            date_iso: d_iso.clone(),
            date_shamsi: date_to_jalali_str(d),
            weekday: WEEKDAYS_FA[persian_weekday(d)].into(),
            is_today: d == today,
            is_past: d_iso < t_iso,
            holiday: hol,
        });
    }
    let sw_iso = days[0].date_iso.clone();
    let ew_iso = days[5].date_iso.clone();

    let mut grid: HashMap<String, HashMap<String, HashMap<String, Option<CalendarItem>>>> = HashMap::new();
    for s in &studio_cfg.slots {
        let mut day_map = HashMap::new();
        for d in &days {
            let mut sh_map = HashMap::new();
            for sh in 1..=max_cap {
                sh_map.insert(sh.to_string(), None);
            }
            day_map.insert(d.date_iso.clone(), sh_map);
        }
        grid.insert(s.clone(), day_map);
    }

    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.date_iso, s.time_slot, s.shift, s.attendance, s.student_code,
                    st.first_name || ' ' || st.last_name, st.gender, st.program_type, st.phone
             FROM sessions s JOIN students st ON st.code = s.student_code
             WHERE s.date_iso BETWEEN ?1 AND ?2 AND s.attendance != 'لغو'",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![sw_iso, ew_iso], |r| {
            Ok((
                r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?,
                r.get::<_, i32>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?,
                r.get::<_, String>(6)?, r.get::<_, String>(7)?, r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row in rows.flatten() {
        let (id, d_iso, slot, sh, att, code, name, gender, prog, phone) = row;
        if let Some(dmap) = grid.get_mut(&slot) {
            if let Some(smap) = dmap.get_mut(&d_iso) {
                let item = if !user.can_see_gender(&gender) {
                    CalendarItem {
                        kind: "blocked".into(),
                        id: 0,
                        title: if gender == "female" { "رزرو سالن (بانوان)".into() } else { "رزرو سالن (آقایان)".into() },
                        student_code: "".into(),
                        program_type: prog,
                        attendance: "".into(),
                        phone: "".into(),
                        notes: "".into(),
                        is_past: d_iso < t_iso,
                    }
                } else {
                    CalendarItem {
                        kind: "session".into(),
                        id,
                        title: name,
                        student_code: code,
                        program_type: prog,
                        attendance: att,
                        phone,
                        notes: "".into(),
                        is_past: d_iso < t_iso,
                    }
                };
                smap.insert(sh.to_string(), Some(item));
            }
        }
    }

    let mut estmt = conn
        .prepare("SELECT id, full_name, phone, date_iso, time_slot, shift, notes FROM edu_bookings WHERE date_iso BETWEEN ?1 AND ?2")
        .map_err(|e| e.to_string())?;
    let erows = estmt
        .query_map(params![sw_iso, ew_iso], |r| {
            Ok((
                r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?,
                r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, i32>(5)?,
                r.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for er in erows.flatten() {
        let (id, name, phone, d_iso, slot, sh, notes) = er;
        if let Some(dmap) = grid.get_mut(&slot) {
            if let Some(smap) = dmap.get_mut(&d_iso) {
                smap.insert(
                    sh.to_string(),
                    Some(CalendarItem {
                        kind: "edu".into(),
                        id,
                        title: format!("آموزش: {}", name),
                        student_code: "".into(),
                        program_type: "آموزش".into(),
                        attendance: "".into(),
                        phone,
                        notes,
                        is_past: d_iso < t_iso,
                    }),
                );
            }
        }
    }

    Ok(CalendarWeekResponse {
        offset,
        week_range: format!("{} تا {}", days[0].date_shamsi, days[5].date_shamsi),
        days,
        slots: studio_cfg.slots,
        max_capacity: max_cap,
        grid,
    })
}

// ---------------- شاگردان و آرشیو ----------------
#[tauri::command]
fn list_students(archived: Option<bool>, state: State<AppState>) -> std::result::Result<Vec<StudentDto>, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let t_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();
    let show_arch = archived.unwrap_or(false);
    let status_cond = if show_arch { "st.status = 'آرشیو'" } else { "st.status != 'آرشیو'" };
    let gender_cond = build_gender_sql(&user, "st");

    let sql = format!(
        "SELECT st.code, st.first_name, st.last_name, st.gender, st.phone,
                COALESCE(st.age, 0), COALESCE(st.height_cm, 0.0), COALESCE(st.base_weight_kg, 0.0),
                st.medical_notes, st.program_type, st.pattern, st.custom_days,
                COALESCE(st.include_holidays, 0), st.default_time,
                st.current_cycle, st.cycle_sessions, st.status, COALESCE(st.archived_at, ''),
                (SELECT COUNT(*) FROM sessions s WHERE s.student_code = st.code AND s.cycle_num = st.current_cycle AND s.attendance != 'لغو' AND s.date_iso >= ?1) AS rem,
                (SELECT COUNT(*) FROM sessions s WHERE s.student_code = st.code AND s.cycle_num = st.current_cycle AND s.attendance != 'لغو' AND s.date_iso < ?1) AS passed,
                (SELECT COUNT(*) FROM sessions s WHERE s.student_code = st.code AND (s.attendance = 'حاضر' OR (s.attendance != 'لغو' AND s.attendance != 'غایب' AND s.date_iso < ?1))) AS attended
         FROM students st
         WHERE {} {}
         ORDER BY st.first_name ASC",
        status_cond, gender_cond
    );

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&t_iso], |r| {
            let gender: String = r.get(3)?;
            let access_level = user.access_for_gender(&gender).to_string();
            Ok(StudentDto {
                code: r.get(0)?,
                first_name: r.get(1)?,
                last_name: r.get(2)?,
                gender,
                phone: r.get(4)?,
                age: r.get(5)?,
                height_cm: r.get(6)?,
                base_weight_kg: r.get(7)?,
                medical_notes: r.get(8)?,
                program_type: r.get(9)?,
                pattern: r.get(10)?,
                custom_days: r.get(11)?,
                include_holidays: r.get::<_, i32>(12)? == 1,
                default_time: r.get(13)?,
                current_cycle: r.get(14)?,
                cycle_sessions: r.get(15)?,
                status: r.get(16)?,
                archived_at: r.get(17)?,
                remaining: r.get(18)?,
                passed: r.get(19)?,
                attended_sessions: r.get(20)?,
                access_level,
            })
        })
        .map_err(|e| e.to_string())?;

    Ok(rows.filter_map(|x| x.ok()).collect())
}

#[tauri::command]
fn preview_schedule(
    studentCode: Option<String>,
    programType: String,
    cycleSessions: i32,
    startDate: String,
    defaultTime: String,
    pattern: String,
    customDays: Option<String>,
    shiftPref: Option<String>,
    includeHolidays: Option<bool>,
    excludeFutureOfStudent: Option<bool>,
    state: State<AppState>,
) -> std::result::Result<SchedulePreview, String> {
    let user = require_user(&state)?;
    if !user.can_manage_students && !user.can_manage_schedule {
        return Err("شما مجوز برنامه‌ریزی جلسات را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let start_d = parse_jalali_or_today(&startDate)?;
    let mut exclude_ids = HashSet::new();

    if excludeFutureOfStudent.unwrap_or(false) {
        if let Some(ref code) = studentCode {
            let t_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();
            if let Ok(cyc) = conn.query_row("SELECT current_cycle FROM students WHERE code=?1", [code], |r| r.get::<_, i32>(0)) {
                if let Ok(mut stmt) = conn.prepare("SELECT id FROM sessions WHERE student_code=?1 AND cycle_num=?2 AND attendance!='لغو' AND date_iso>=?3") {
                    if let Ok(rows) = stmt.query_map(params![code, cyc, t_iso], |r| r.get::<_, i64>(0)) {
                        for id in rows.flatten() {
                            exclude_ids.insert(id);
                        }
                    }
                }
            }
        }
    }

    compute_schedule_plan(
        &conn,
        studentCode.as_deref().filter(|s| !s.is_empty()),
        programType.trim(),
        cycleSessions.max(1),
        start_d,
        &normalize_slot(&defaultTime),
        pattern.trim(),
        customDays.as_deref().unwrap_or(""),
        shiftPref.as_deref().unwrap_or("auto"),
        includeHolidays.unwrap_or(false),
        &exclude_ids,
    )
}

#[tauri::command]
fn add_student(
    firstName: String,
    lastName: String,
    gender: String,
    phone: String,
    age: Option<i32>,
    heightCm: Option<f64>,
    baseWeightKg: Option<f64>,
    medicalNotes: String,
    programType: String,
    pattern: String,
    customDays: Option<String>,
    includeHolidays: Option<bool>,
    defaultTime: String,
    shiftPref: Option<String>,
    cycleSessions: i32,
    startDate: String,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_students {
        return Err("شما مجوز ثبت شاگرد جدید را ندارید.".into());
    }
    if firstName.trim().is_empty() || lastName.trim().is_empty() {
        return Err("نام و نام خانوادگی الزامی است.".into());
    }
    let final_gender = if gender.trim() == "female" { "female" } else { "male" };
    if !user.can_see_gender(final_gender) {
        return Err("مجوز ثبت شاگرد با این جنسیت را ندارید.".into());
    }

    let start_d = parse_jalali_or_today(&startDate)?;
    let slot = normalize_slot(&defaultTime);
    let cdays = customDays.unwrap_or_default();
    let spref = shiftPref.unwrap_or_else(|| "auto".into());
    let inc_hol = includeHolidays.unwrap_or(false);
    let phone_clean = normalize_digits(phone.trim());

    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let code = next_student_code(&tx);
    let now = Local::now().format("%Y-%m-%d %H:%M").to_string();

    let preview = compute_schedule_plan(
        &tx,
        Some(&code),
        programType.trim(),
        cycleSessions.max(1),
        start_d,
        &slot,
        pattern.trim(),
        &cdays,
        &spref,
        inc_hol,
        &HashSet::new(),
    )?;
    if preview.planned.is_empty() {
        return Err("هیچ جلسه آزادی با این ساعت و الگو برای چیدمان پیدا نشد.".into());
    }

    tx.execute(
        "INSERT INTO students (code, first_name, last_name, gender, phone, age, height_cm, base_weight_kg, medical_notes, program_type, pattern, custom_days, include_holidays, default_time, shift_pref, current_cycle, cycle_sessions, status, created_at, archived_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 1, ?16, 'فعال', ?17, '')",
        params![
            code,
            firstName.trim(),
            lastName.trim(),
            final_gender,
            phone_clean,
            age.unwrap_or(0).max(0),
            heightCm.unwrap_or(0.0).max(0.0),
            baseWeightKg.unwrap_or(0.0).max(0.0),
            medicalNotes.trim(),
            programType.trim(),
            pattern.trim(),
            cdays.trim(),
            inc_hol as i32,
            slot,
            spref,
            cycleSessions,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    for p in &preview.planned {
        tx.execute(
            "INSERT INTO sessions (student_code, cycle_num, session_num, date_iso, date_shamsi, weekday, time_slot, shift, attendance)
             VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, 'ثبت‌نشده')",
            params![code, p.session_num, p.date_iso, p.date_shamsi, p.weekday, p.time_slot, p.shift],
        )
        .map_err(|e| e.to_string())?;
    }

    log_audit(
        &tx,
        &user.display_name,
        "ثبت شاگرد جدید",
        &code,
        &format!("{} {} ({} جلسه)", firstName.trim(), lastName.trim(), preview.planned.len()),
    );
    tx.commit().map_err(|e| e.to_string())?;
    Ok(code)
}

#[tauri::command]
fn update_student(
    code: String,
    firstName: String,
    lastName: String,
    gender: String,
    phone: String,
    age: Option<i32>,
    heightCm: Option<f64>,
    baseWeightKg: Option<f64>,
    medicalNotes: String,
    programType: String,
    pattern: String,
    customDays: Option<String>,
    includeHolidays: Option<bool>,
    defaultTime: String,
    cycleSessions: i32,
    state: State<AppState>,
) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_students {
        return Err("شما مجوز ویرایش مشخصات شاگرد را ندارید.".into());
    }
    if firstName.trim().is_empty() || lastName.trim().is_empty() {
        return Err("نام و نام خانوادگی الزامی است.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;

    let final_gender = if gender.trim() == "female" { "female" } else { "male" };
    if !user.can_see_gender(final_gender) {
        return Err("تغییر جنسیت به دسته‌ای که دسترسی ندارید مجاز نیست.".into());
    }

    let phone_clean = normalize_digits(phone.trim());
    let inc_hol = includeHolidays.unwrap_or(false) as i32;
    conn.execute(
        "UPDATE students SET first_name=?1, last_name=?2, gender=?3, phone=?4, age=?5, height_cm=?6, base_weight_kg=?7, medical_notes=?8, program_type=?9, pattern=?10, custom_days=?11, include_holidays=?12, default_time=?13, cycle_sessions=?14 WHERE code=?15",
        params![
            firstName.trim(),
            lastName.trim(),
            final_gender,
            phone_clean,
            age.unwrap_or(0).max(0),
            heightCm.unwrap_or(0.0).max(0.0),
            baseWeightKg.unwrap_or(0.0).max(0.0),
            medicalNotes.trim(),
            programType.trim(),
            pattern.trim(),
            customDays.unwrap_or_default().trim(),
            inc_hol,
            normalize_slot(&defaultTime),
            cycleSessions,
            code
        ],
    )
    .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "ویرایش مشخصات شاگرد", &code, &format!("{} {}", firstName.trim(), lastName.trim()));
    Ok(())
}

#[tauri::command]
fn archive_student(code: String, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_students {
        return Err("شما مجوز آرشیو کردن شاگرد را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;
    let status: String = conn
        .query_row("SELECT status FROM students WHERE code=?1", [&code], |r| r.get(0))
        .map_err(|_| "شاگرد پیدا نشد.")?;
    let (new_status, arch_at) = if status == "آرشیو" {
        ("فعال", String::new())
    } else {
        ("آرشیو", today_jalali_str())
    };
    conn.execute(
        "UPDATE students SET status=?1, archived_at=?2 WHERE code=?3",
        params![new_status, arch_at, code],
    )
    .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, if new_status == "آرشیو" { "انتقال به آرشیو" } else { "بازیابی از آرشیو" }, &code, "");
    Ok(if new_status == "آرشیو" {
        "پرونده به آرشیو منتقل شد (تمام سوابق حفظ شد).".into()
    } else {
        "پرونده از آرشیو بازیابی و فعال شد.".into()
    })
}

#[tauri::command]
fn delete_student(code: String, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let name: String = conn
        .query_row("SELECT first_name || ' ' || last_name FROM students WHERE code=?1", [&code], |r| r.get(0))
        .unwrap_or_default();
    conn.execute("DELETE FROM students WHERE code = ?1", [&code])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "حذف کامل پرونده", &code, &name);
    Ok(())
}

// ---------------- تمدید، جابه‌جایی گروهی، تک‌جلسه جبرانی و فریز ----------------
#[tauri::command]
fn get_student_schedule(code: String, state: State<AppState>) -> std::result::Result<StudentScheduleResponse, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;
    let t_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();

    let mut stmt = conn
        .prepare(
            "SELECT id, cycle_num, session_num, date_iso, date_shamsi, weekday, time_slot, shift, attendance
             FROM sessions WHERE student_code=?1 ORDER BY cycle_num DESC, date_iso ASC, time_slot ASC",
        )
        .map_err(|e| e.to_string())?;
    let sessions: Vec<SessionDto> = stmt
        .query_map([&code], |r| {
            let d_iso: String = r.get(3)?;
            Ok(SessionDto {
                id: r.get(0)?,
                cycle_num: r.get(1)?,
                session_num: r.get(2)?,
                is_past: d_iso < t_iso,
                date_iso: d_iso,
                date_shamsi: r.get(4)?,
                weekday: r.get(5)?,
                time_slot: r.get(6)?,
                shift: r.get(7)?,
                attendance: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut fstmt = conn
        .prepare(
            "SELECT id, start_date_shamsi, end_date_shamsi, freeze_days, shifted_sessions, reason, created_at
             FROM freeze_logs WHERE student_code=?1 ORDER BY id DESC",
        )
        .map_err(|e| e.to_string())?;
    let freezes: Vec<FreezeLogDto> = fstmt
        .query_map([&code], |r| {
            Ok(FreezeLogDto {
                id: r.get(0)?,
                start_date_shamsi: r.get(1)?,
                end_date_shamsi: r.get(2)?,
                freeze_days: r.get(3)?,
                shifted_sessions: r.get(4)?,
                reason: r.get(5)?,
                created_at: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    Ok(StudentScheduleResponse { sessions, freezes })
}

#[tauri::command]
fn renew_student(
    code: String,
    startDate: Option<String>,
    cycleSessions: Option<i32>,
    programType: Option<String>,
    pattern: Option<String>,
    defaultTime: Option<String>,
    shiftPref: Option<String>,
    includeHolidays: Option<bool>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز تمدید دوره را ندارید.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;

    let (cyc, old_csess, old_prog, old_pat, old_cdays, old_time, old_spref, old_hol): (i32, i32, String, String, String, String, String, i32) = conn
        .query_row(
            "SELECT current_cycle, cycle_sessions, program_type, pattern, custom_days, default_time, shift_pref, COALESCE(include_holidays, 0) FROM students WHERE code=?1",
            [&code],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .map_err(|_| "شاگرد پیدا نشد.")?;

    let new_cyc = cyc + 1;
    let csess = cycleSessions.unwrap_or(old_csess).max(1);
    let prog = programType.filter(|s| !s.trim().is_empty()).unwrap_or(old_prog);
    let pat = pattern.filter(|s| !s.trim().is_empty()).unwrap_or(old_pat);
    let time = defaultTime.filter(|s| !s.trim().is_empty()).map(|t| normalize_slot(&t)).unwrap_or(old_time);
    let spref = shiftPref.filter(|s| !s.trim().is_empty()).unwrap_or(old_spref);
    let inc_hol = includeHolidays.unwrap_or(old_hol == 1);
    let start_d = parse_jalali_or_today(startDate.as_deref().unwrap_or(""))?;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let preview = compute_schedule_plan(
        &tx,
        Some(&code),
        &prog,
        csess,
        start_d,
        &time,
        &pat,
        &old_cdays,
        &spref,
        inc_hol,
        &HashSet::new(),
    )?;
    if preview.planned.is_empty() {
        return Err("ظرفیت آزادی برای چیدمان دوره جدید پیدا نشد.".into());
    }

    tx.execute(
        "UPDATE students SET current_cycle=?1, cycle_sessions=?2, program_type=?3, pattern=?4, default_time=?5, include_holidays=?6, status='فعال', archived_at='' WHERE code=?7",
        params![new_cyc, csess, prog, pat, time, inc_hol as i32, code],
    )
    .map_err(|e| e.to_string())?;

    for p in &preview.planned {
        tx.execute(
            "INSERT INTO sessions (student_code, cycle_num, session_num, date_iso, date_shamsi, weekday, time_slot, shift, attendance)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ثبت‌نشده')",
            params![code, new_cyc, p.session_num, p.date_iso, p.date_shamsi, p.weekday, p.time_slot, p.shift],
        )
        .map_err(|e| e.to_string())?;
    }

    log_audit(&tx, &user.display_name, "تمدید دوره", &code, &format!("دوره {} ({} جلسه)", new_cyc, preview.planned.len()));
    tx.commit().map_err(|e| e.to_string())?;
    Ok(format!("دوره {} تمدید شد ({} جلسه چیدمان شد).", new_cyc, preview.planned.len()))
}

#[tauri::command]
fn bulk_reschedule(
    code: String,
    startDate: String,
    pattern: String,
    defaultTime: String,
    shiftPref: Option<String>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز جابه‌جایی جلسات را ندارید.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;

    let (cyc, prog, cdays, inc_hol): (i32, String, String, i32) = conn
        .query_row(
            "SELECT current_cycle, program_type, custom_days, COALESCE(include_holidays, 0) FROM students WHERE code=?1",
            [&code],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "شاگرد پیدا نشد.")?;

    let t_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();
    let future_ids: Vec<i64> = {
        let mut stmt = conn
            .prepare("SELECT id FROM sessions WHERE student_code=?1 AND cycle_num=?2 AND attendance!='لغو' AND date_iso>=?3 ORDER BY date_iso ASC")
            .map_err(|e| e.to_string())?;
        let res = stmt
            .query_map(params![code, cyc, t_iso], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .filter_map(|x| x.ok())
            .collect();
        res
    };
    if future_ids.is_empty() {
        return Err("جلسه آینده‌ای در دوره جاری برای جابه‌جایی وجود ندارد.".into());
    }

    let start_d = parse_jalali_or_today(&startDate)?;
    let slot = normalize_slot(&defaultTime);
    let spref = shiftPref.unwrap_or_else(|| "auto".into());
    let exclude_set: HashSet<i64> = future_ids.iter().copied().collect();

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let preview = compute_schedule_plan(
        &tx,
        Some(&code),
        &prog,
        future_ids.len() as i32,
        start_d,
        &slot,
        pattern.trim(),
        &cdays,
        &spref,
        inc_hol == 1,
        &exclude_set,
    )?;
    if preview.planned.len() < future_ids.len() {
        return Err("تداخل یا تکمیل ظرفیت اجازه جابه‌جایی همه جلسات را نداد.".into());
    }

    for (idx, sid) in future_ids.iter().enumerate() {
        tx.execute(
            "UPDATE sessions SET date_iso=?1 WHERE id=?2",
            params![format!("9999-01-{:02}", (idx % 28) + 1), sid],
        )
        .map_err(|e| e.to_string())?;
    }
    for (sid, p) in future_ids.iter().zip(preview.planned.iter()) {
        tx.execute(
            "UPDATE sessions SET date_iso=?1, date_shamsi=?2, weekday=?3, time_slot=?4, shift=?5 WHERE id=?6",
            params![p.date_iso, p.date_shamsi, p.weekday, p.time_slot, p.shift, sid],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "UPDATE students SET pattern=?1, default_time=?2 WHERE code=?3",
        params![pattern.trim(), slot, code],
    )
    .map_err(|e| e.to_string())?;

    log_audit(&tx, &user.display_name, "جابه‌جایی گروهی جلسات", &code, &format!("{} جلسه به {} ساعت {}", future_ids.len(), pattern.trim(), slot));
    tx.commit().map_err(|e| e.to_string())?;
    Ok(format!("{} جلسه آینده با موفقیت جابه‌جا شد.", future_ids.len()))
}

#[tauri::command]
fn add_single_session(
    studentCode: String,
    dateShamsi: String,
    timeSlot: String,
    shiftPref: Option<String>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز ثبت جلسه را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &studentCode)?;

    let (cyc, prog): (i32, String) = conn
        .query_row(
            "SELECT current_cycle, program_type FROM students WHERE code=?1",
            [&studentCode],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "شاگرد پیدا نشد.")?;

    let d = parse_jalali_or_today(&dateShamsi)?;
    let d_iso = d.format("%Y-%m-%d").to_string();
    let d_sh = date_to_jalali_str(d);
    let slot = normalize_slot(&timeSlot);
    let spref = shiftPref.unwrap_or_else(|| "auto".into());

    let free_shift = check_slot_compatibility(&conn, &d_iso, &slot, &prog, &spref, Some(&studentCode), &HashSet::new())?;
    let max_num: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(session_num), 0) FROM sessions WHERE student_code=?1 AND cycle_num=?2",
            params![studentCode, cyc],
            |r| r.get(0),
        )
        .unwrap_or(0);

    conn.execute(
        "INSERT INTO sessions (student_code, cycle_num, session_num, date_iso, date_shamsi, weekday, time_slot, shift, attendance)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ثبت‌نشده')",
        params![studentCode, cyc, max_num + 1, d_iso, d_sh, WEEKDAYS_FA[persian_weekday(d)], slot, free_shift],
    )
    .map_err(|e| e.to_string())?;

    log_audit(&conn, &user.display_name, "ثبت تک‌جلسه جبرانی", &studentCode, &format!("{} ساعت {}", d_sh, slot));
    Ok(format!("تک‌جلسه در تاریخ {} ساعت {} (شیفت {}) ثبت شد.", d_sh, slot, free_shift))
}

#[tauri::command]
fn delete_session(sessionId: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز حذف جلسه را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let (code, dt): (String, String) = conn
        .query_row("SELECT student_code, date_shamsi FROM sessions WHERE id=?1", [sessionId], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| "جلسه پیدا نشد.")?;
    ensure_student_basic(&conn, &user, &code)?;
    conn.execute("DELETE FROM sessions WHERE id=?1", [sessionId])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "حذف جلسه", &code, &dt);
    Ok(())
}

#[tauri::command]
fn preview_freeze(
    code: String,
    startDate: String,
    freezeDays: i32,
    state: State<AppState>,
) -> std::result::Result<FreezePreview, String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز فریز دوره را ندارید.".into());
    }
    if freezeDays < 1 || freezeDays > 180 {
        return Err("تعداد روز فریز باید بین ۱ تا ۱۸۰ روز باشد.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;

    let (cyc, prog, pat, cdays, time, spref, inc_hol): (i32, String, String, String, String, String, i32) = conn
        .query_row(
            "SELECT current_cycle, program_type, pattern, custom_days, default_time, shift_pref, COALESCE(include_holidays, 0) FROM students WHERE code=?1",
            [&code],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .map_err(|_| "شاگرد پیدا نشد.")?;

    let start_d = parse_jalali_or_today(&startDate)?;
    let start_iso = start_d.format("%Y-%m-%d").to_string();
    let resume_d = start_d + Duration::days(freezeDays as i64);

    let mut stmt = conn
        .prepare("SELECT id, date_shamsi FROM sessions WHERE student_code=?1 AND cycle_num=?2 AND attendance!='لغو' AND date_iso>=?3 ORDER BY date_iso ASC")
        .map_err(|e| e.to_string())?;
    let affected: Vec<(i64, String)> = stmt
        .query_map(params![code, cyc, start_iso], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    if affected.is_empty() {
        return Err("هیچ جلسه‌ای از این تاریخ به بعد در دوره جاری برای فریز وجود ندارد.".into());
    }

    let exclude_set: HashSet<i64> = affected.iter().map(|(id, _)| *id).collect();
    let plan = compute_schedule_plan(
        &conn,
        Some(&code),
        &prog,
        affected.len() as i32,
        resume_d,
        &time,
        &pat,
        &cdays,
        &spref,
        inc_hol == 1,
        &exclude_set,
    )?;

    let changes: Vec<FreezeChange> = affected
        .iter()
        .zip(plan.planned.iter())
        .map(|((sid, old_sh), p)| FreezeChange {
            session_id: *sid,
            old_date_shamsi: old_sh.clone(),
            new_date_shamsi: p.date_shamsi.clone(),
            new_weekday: p.weekday.clone(),
            time_slot: p.time_slot.clone(),
            shift: p.shift,
        })
        .collect();

    Ok(FreezePreview {
        affected_count: affected.len(),
        resume_date_shamsi: date_to_jalali_str(resume_d),
        changes,
        skipped_holidays: plan.skipped_holidays,
        conflicts: plan.conflicts,
    })
}

#[tauri::command]
fn apply_freeze(
    code: String,
    startDate: String,
    freezeDays: i32,
    reason: String,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز فریز دوره را ندارید.".into());
    }
    if freezeDays < 1 || freezeDays > 180 {
        return Err("تعداد روز فریز باید بین ۱ تا ۱۸۰ روز باشد.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &code)?;

    let (cyc, prog, pat, cdays, time, spref, inc_hol): (i32, String, String, String, String, String, i32) = conn
        .query_row(
            "SELECT current_cycle, program_type, pattern, custom_days, default_time, shift_pref, COALESCE(include_holidays, 0) FROM students WHERE code=?1",
            [&code],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .map_err(|_| "شاگرد پیدا نشد.")?;

    let start_d = parse_jalali_or_today(&startDate)?;
    let start_iso = start_d.format("%Y-%m-%d").to_string();
    let resume_d = start_d + Duration::days(freezeDays as i64);

    let affected_ids: Vec<i64> = {
        let mut stmt = conn
            .prepare("SELECT id FROM sessions WHERE student_code=?1 AND cycle_num=?2 AND attendance!='لغو' AND date_iso>=?3 ORDER BY date_iso ASC")
            .map_err(|e| e.to_string())?;
        let res = stmt
            .query_map(params![code, cyc, start_iso], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .filter_map(|x| x.ok())
            .collect();
        res
    };
    if affected_ids.is_empty() {
        return Err("جلسه‌ای برای فریز پیدا نشد.".into());
    }

    let exclude_set: HashSet<i64> = affected_ids.iter().copied().collect();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let plan = compute_schedule_plan(
        &tx,
        Some(&code),
        &prog,
        affected_ids.len() as i32,
        resume_d,
        &time,
        &pat,
        &cdays,
        &spref,
        inc_hol == 1,
        &exclude_set,
    )?;
    if plan.planned.len() < affected_ids.len() {
        return Err("ظرفیت آزاد کافی پس از پایان فریز وجود ندارد.".into());
    }

    for (idx, sid) in affected_ids.iter().enumerate() {
        tx.execute(
            "UPDATE sessions SET date_iso=?1 WHERE id=?2",
            params![format!("9998-01-{:02}", (idx % 28) + 1), sid],
        )
        .map_err(|e| e.to_string())?;
    }
    for (sid, p) in affected_ids.iter().zip(plan.planned.iter()) {
        tx.execute(
            "UPDATE sessions SET date_iso=?1, date_shamsi=?2, weekday=?3, time_slot=?4, shift=?5 WHERE id=?6",
            params![p.date_iso, p.date_shamsi, p.weekday, p.time_slot, p.shift, sid],
        )
        .map_err(|e| e.to_string())?;
    }

    let start_sh = date_to_jalali_str(start_d);
    let end_sh = date_to_jalali_str(resume_d);
    let created = today_jalali_str();
    tx.execute(
        "INSERT INTO freeze_logs (student_code, start_date_shamsi, end_date_shamsi, freeze_days, shifted_sessions, reason, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![code, start_sh, end_sh, freezeDays, affected_ids.len() as i32, reason.trim(), created],
    )
    .map_err(|e| e.to_string())?;

    log_audit(&tx, &user.display_name, "فریز دوره", &code, &format!("{} روز از {} ({} جلسه)", freezeDays, start_sh, affected_ids.len()));
    tx.commit().map_err(|e| e.to_string())?;
    Ok(format!("فریز {} روزه اعمال شد و {} جلسه به بعد از {} منتقل گردید.", freezeDays, affected_ids.len(), end_sh))
}

// ---------------- آموزش و حضور/غیاب ----------------
#[tauri::command]
fn add_edu_booking(
    fullName: String,
    phone: String,
    dateIso: String,
    timeSlot: String,
    shift: String,
    notes: String,
    state: State<AppState>,
) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز ثبت جلسه آموزش را ندارید.".into());
    }
    if fullName.trim().is_empty() {
        return Err("نام فرد الزامی است.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let free_shift = check_slot_compatibility(&conn, &dateIso, &timeSlot, "آموزش", &shift, None, &HashSet::new())?;
    let d = NaiveDate::parse_from_str(&dateIso, "%Y-%m-%d").unwrap_or_else(|_| Local::now().date_naive());
    let phone_clean = normalize_digits(phone.trim());
    conn.execute(
        "INSERT INTO edu_bookings (full_name, phone, date_iso, date_shamsi, weekday, time_slot, shift, notes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            fullName.trim(),
            phone_clean,
            dateIso,
            date_to_jalali_str(d),
            WEEKDAYS_FA[persian_weekday(d)],
            timeSlot,
            free_shift,
            notes.trim()
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn delete_edu_booking(id: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز حذف رزرو آموزش را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    conn.execute("DELETE FROM edu_bookings WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn mark_attendance(sessionId: i64, status: String, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_schedule {
        return Err("شما مجوز ثبت حضور/غیاب را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let code: String = conn
        .query_row("SELECT student_code FROM sessions WHERE id=?1", [sessionId], |r| r.get(0))
        .map_err(|_| "جلسه پیدا نشد.")?;
    ensure_student_basic(&conn, &user, &code)?;
    conn.execute("UPDATE sessions SET attendance = ?1 WHERE id = ?2", params![status, sessionId])
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------- مدیریت تعطیلات ----------------
#[tauri::command]
fn list_holidays(state: State<AppState>) -> std::result::Result<Vec<HolidayDto>, String> {
    let _ = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let mut stmt = conn
        .prepare(
            "SELECT h.date_iso, h.date_shamsi, h.title,
                    (SELECT COUNT(*) FROM sessions s WHERE s.date_iso = h.date_iso AND s.attendance != 'لغو')
             FROM holidays h ORDER BY h.date_iso ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(HolidayDto {
                date_iso: r.get(0)?,
                date_shamsi: r.get(1)?,
                title: r.get(2)?,
                sessions_count: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

#[tauri::command]
fn add_holiday(dateShamsi: String, title: String, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_holidays {
        return Err("شما مجوز مدیریت تعطیلات را ندارید.".into());
    }
    let d = parse_jalali_strict(&dateShamsi)?;
    let d_iso = d.format("%Y-%m-%d").to_string();
    let d_sh = date_to_jalali_str(d);
    let t = if title.trim().is_empty() { "تعطیل رسمی" } else { title.trim() };

    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    conn.execute(
        "INSERT OR REPLACE INTO holidays (date_iso, date_shamsi, title) VALUES (?1, ?2, ?3)",
        params![d_iso, d_sh, t],
    )
    .map_err(|e| e.to_string())?;

    let existing: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE date_iso=?1 AND attendance!='لغو'",
            [&d_iso],
            |r| r.get(0),
        )
        .unwrap_or(0);

    log_audit(&conn, &user.display_name, "ثبت تعطیلی", &d_sh, t);
    if existing > 0 {
        Ok(format!("تعطیلی {} ثبت شد. توجه: {} جلسه از قبل در این روز ثبت شده است.", d_sh, existing))
    } else {
        Ok(format!("تعطیلی {} ({}) با موفقیت ثبت شد.", d_sh, t))
    }
}

#[tauri::command]
fn delete_holiday(dateIso: String, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_holidays {
        return Err("شما مجوز حذف تعطیلی را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    conn.execute("DELETE FROM holidays WHERE date_iso=?1", [&dateIso])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "حذف تعطیلی", &dateIso, "");
    Ok(())
}

#[tauri::command]
fn reset_default_holidays(state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_holidays {
        return Err("شما مجوز بازیابی تعطیلات را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    seed_holidays(&conn);
    log_audit(&conn, &user.display_name, "بازیابی تعطیلات پیش‌فرض", "۱۴۰۵-۱۴۰۷", "");
    Ok("تعطیلات رسمی ۱۴۰۵ تا ۱۴۰۷ مجدداً اضافه شدند.".into())
}

// ---------------- برنامه تمرینی و لاگ تمرین ----------------
#[tauri::command]
fn get_workout_plans(studentCode: String, state: State<AppState>) -> std::result::Result<Vec<WorkoutPlanDto>, String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز مشاهده برنامه‌های تمرینی را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;

    let mut pstmt = conn
        .prepare("SELECT id, title, is_active, notes, created_at FROM workout_plans WHERE student_code=?1 ORDER BY is_active DESC, id DESC")
        .map_err(|e| e.to_string())?;
    let plan_rows: Vec<(i64, String, i32, String, String)> = pstmt
        .query_map([&studentCode], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut out = Vec::new();
    for (pid, title, is_act, notes, created_at) in plan_rows {
        let mut dstmt = conn
            .prepare("SELECT id, day_order, title FROM workout_plan_days WHERE plan_id=?1 ORDER BY day_order ASC, id ASC")
            .map_err(|e| e.to_string())?;
        let day_rows: Vec<(i64, i32, String)> = dstmt
            .query_map([pid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .filter_map(|x| x.ok())
            .collect();

        let mut days = Vec::new();
        for (did, dorder, dtitle) in day_rows {
            let mut estmt = conn
                .prepare("SELECT id, ex_order, exercise_name, target_sets, target_reps, notes FROM workout_plan_exercises WHERE day_id=?1 ORDER BY ex_order ASC, id ASC")
                .map_err(|e| e.to_string())?;
            let ex_rows: Vec<(i64, i32, String, i32, String, String)> = estmt
                .query_map([did], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|x| x.ok())
                .collect();

            let mut exercises = Vec::new();
            for (eid, eorder, ename, tsets, treps, enotes) in ex_rows {
                let last_log = conn
                    .query_row(
                        "SELECT log_date, sets, reps, weight, rir_tag FROM workout_logs WHERE student_code=?1 AND exercise=?2 ORDER BY log_date DESC, id DESC LIMIT 1",
                        params![studentCode, ename],
                        |r| {
                            Ok(LastExerciseLog {
                                log_date: r.get(0)?,
                                sets: r.get(1)?,
                                reps: r.get(2)?,
                                weight: r.get(3)?,
                                rir_tag: r.get(4)?,
                            })
                        },
                    )
                    .ok();

                exercises.push(PlanExerciseDto {
                    id: eid,
                    ex_order: eorder,
                    exercise_name: ename,
                    target_sets: tsets,
                    target_reps: treps,
                    notes: enotes,
                    last_log,
                });
            }

            days.push(PlanDayDto {
                id: did,
                day_order: dorder,
                title: dtitle,
                exercises,
            });
        }

        out.push(WorkoutPlanDto {
            id: pid,
            title,
            is_active: is_act == 1,
            notes,
            created_at,
            days,
        });
    }

    Ok(out)
}

#[tauri::command]
fn save_workout_plan(
    studentCode: String,
    planId: Option<i64>,
    title: String,
    notes: String,
    makeNew: bool,
    days: Vec<PlanDayInput>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز ثبت برنامه تمرینی را ندارید.".into());
    }
    if title.trim().is_empty() {
        return Err("عنوان برنامه تمرینی الزامی است.".into());
    }
    if days.is_empty() {
        return Err("حداقل یک روز (پلن) باید در برنامه وجود داشته باشد.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let today = today_jalali_str();

    let pid = if makeNew || planId.is_none() {
        tx.execute("UPDATE workout_plans SET is_active = 0 WHERE student_code = ?1", [&studentCode])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO workout_plans (student_code, title, is_active, notes, created_at) VALUES (?1, ?2, 1, ?3, ?4)",
            params![studentCode, title.trim(), notes.trim(), today],
        )
        .map_err(|e| e.to_string())?;
        tx.last_insert_rowid()
    } else {
        let id = planId.unwrap();
        tx.execute(
            "UPDATE workout_plans SET title=?1, notes=?2 WHERE id=?3 AND student_code=?4",
            params![title.trim(), notes.trim(), id, studentCode],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM workout_plan_days WHERE plan_id=?1", [id])
            .map_err(|e| e.to_string())?;
        id
    };

    for (d_idx, day) in days.iter().enumerate() {
        let dtitle = if day.title.trim().is_empty() {
            format!("پلن {}", d_idx + 1)
        } else {
            day.title.trim().to_string()
        };
        tx.execute(
            "INSERT INTO workout_plan_days (plan_id, day_order, title) VALUES (?1, ?2, ?3)",
            params![pid, (d_idx as i32) + 1, dtitle],
        )
        .map_err(|e| e.to_string())?;
        let did = tx.last_insert_rowid();

        for (e_idx, ex) in day.exercises.iter().enumerate() {
            if ex.exerciseName.trim().is_empty() {
                continue;
            }
            let reps_clean = normalize_digits(ex.targetReps.trim());
            tx.execute(
                "INSERT INTO workout_plan_exercises (day_id, ex_order, exercise_name, target_sets, target_reps, notes)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    did,
                    (e_idx as i32) + 1,
                    ex.exerciseName.trim(),
                    ex.targetSets.max(1),
                    if reps_clean.is_empty() { "10" } else { reps_clean.as_str() },
                    ex.notes.trim()
                ],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(if makeNew || planId.is_none() {
        "برنامه تمرینی جدید ثبت و فعال شد (برنامه قبلی در تاریخچه حفظ شد).".into()
    } else {
        "برنامه تمرینی با موفقیت ویرایش شد.".into()
    })
}

#[tauri::command]
fn activate_workout_plan(studentCode: String, planId: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز تغییر برنامه تمرینی را ندارید.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE workout_plans SET is_active = 0 WHERE student_code = ?1", [&studentCode])
        .map_err(|e| e.to_string())?;
    tx.execute("UPDATE workout_plans SET is_active = 1 WHERE id = ?1 AND student_code = ?2", params![planId, studentCode])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn delete_workout_plan(studentCode: String, planId: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز حذف برنامه تمرینی را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    conn.execute("DELETE FROM workout_plans WHERE id=?1 AND student_code=?2", params![planId, studentCode])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn add_workout_batch(
    studentCode: String,
    logDate: Option<String>,
    planId: Option<i64>,
    planDayId: Option<i64>,
    entries: Vec<WorkoutEntryInput>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز ثبت لاگ تمرین را ندارید.".into());
    }
    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;

    let dt = match logDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => today_jalali_str(),
    };

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut count = 0;
    for e in &entries {
        if e.exercise.trim().is_empty() || e.sets <= 0 || e.reps <= 0 {
            continue;
        }
        tx.execute(
            "INSERT INTO workout_logs (student_code, log_date, exercise, sets, reps, weight, rir_tag, plan_id, plan_day_id, notes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                studentCode, dt, e.exercise.trim(), e.sets, e.reps, e.weight,
                e.rirTag.trim(), planId, planDayId, e.notes.as_deref().unwrap_or("").trim()
            ],
        )
        .map_err(|err| err.to_string())?;
        count += 1;
    }
    if count == 0 {
        return Err("حداقل یک حرکت با ست و تکرار معتبر وارد کنید.".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(format!("{} حرکت در تاریخ {} با موفقیت ثبت شد.", count, dt))
}

#[tauri::command]
fn add_workout_log(
    studentCode: String,
    logDate: Option<String>,
    exercise: String,
    sets: i32,
    reps: i32,
    weight: f64,
    rirTag: String,
    state: State<AppState>,
) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز ثبت لاگ تمرین را ندارید.".into());
    }
    if exercise.trim().is_empty() {
        return Err("نام حرکت الزامی است.".into());
    }
    let dt = match logDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => today_jalali_str(),
    };
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    conn.execute(
        "INSERT INTO workout_logs (student_code, log_date, exercise, sets, reps, weight, rir_tag, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '')",
        params![studentCode, dt, exercise.trim(), sets, reps, weight, rirTag],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn delete_workout_log(id: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز حذف لاگ تمرین را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let code: String = conn
        .query_row("SELECT student_code FROM workout_logs WHERE id=?1", [id], |r| r.get(0))
        .map_err(|_| "رکورد پیدا نشد.")?;
    ensure_student_full(&conn, &user, &code)?;
    conn.execute("DELETE FROM workout_logs WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_workout_logs(studentCode: String, state: State<AppState>) -> std::result::Result<Vec<WorkoutLog>, String> {
    let user = require_user(&state)?;
    if !user.can_manage_workouts {
        return Err("شما مجوز مشاهده لاگ تمرین را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    let mut stmt = conn
        .prepare("SELECT id, student_code, log_date, exercise, sets, reps, weight, rir_tag, COALESCE(notes, '') FROM workout_logs WHERE student_code=?1 ORDER BY log_date DESC, id DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([studentCode], |r| {
            Ok(WorkoutLog {
                id: r.get(0)?,
                student_code: r.get(1)?,
                log_date: r.get(2)?,
                exercise: r.get(3)?,
                sets: r.get(4)?,
                reps: r.get(5)?,
                weight: r.get(6)?,
                rir_tag: r.get(7)?,
                notes: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

// ---------------- بادی آنالیز ----------------
#[tauri::command]
fn add_body_metric(
    studentCode: String,
    recordedDate: Option<String>,
    heightCm: f64,
    weightKg: f64,
    age: i32,
    visceralFat: f64,
    waistCm: f64,
    smmKg: f64,
    pbfPercent: f64,
    state: State<AppState>,
) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_body {
        return Err("شما مجوز ثبت بادی آنالیز را ندارید.".into());
    }
    let dt = match recordedDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => today_jalali_str(),
    };
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    conn.execute(
        "INSERT INTO body_metrics (student_code, recorded_date, height_cm, weight_kg, age, visceral_fat, waist_cm, smm_kg, pbf_percent) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![studentCode, dt, heightCm, weightKg, age, visceralFat, waistCm, smmKg, pbfPercent],
    )
    .map_err(|e| e.to_string())?;

    let _ = conn.execute(
        "UPDATE students SET
            age = CASE WHEN age = 0 AND ?1 > 0 THEN ?1 ELSE age END,
            height_cm = CASE WHEN height_cm = 0 AND ?2 > 0 THEN ?2 ELSE height_cm END,
            base_weight_kg = CASE WHEN base_weight_kg = 0 AND ?3 > 0 THEN ?3 ELSE base_weight_kg END
         WHERE code = ?4",
        params![age, heightCm, weightKg, studentCode],
    );
    Ok(())
}

#[tauri::command]
fn delete_body_metric(id: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    if !user.can_manage_body {
        return Err("شما مجوز حذف بادی آنالیز را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let code: String = conn
        .query_row("SELECT student_code FROM body_metrics WHERE id=?1", [id], |r| r.get(0))
        .map_err(|_| "رکورد پیدا نشد.")?;
    ensure_student_full(&conn, &user, &code)?;
    conn.execute("DELETE FROM body_metrics WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_body_metrics(studentCode: String, state: State<AppState>) -> std::result::Result<Vec<BodyMetric>, String> {
    let user = require_user(&state)?;
    if !user.can_manage_body {
        return Err("شما مجوز مشاهده ترکیب بدنی را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_full(&conn, &user, &studentCode)?;
    let mut stmt = conn
        .prepare("SELECT id, student_code, recorded_date, height_cm, weight_kg, age, visceral_fat, waist_cm, smm_kg, pbf_percent FROM body_metrics WHERE student_code=?1 ORDER BY recorded_date DESC, id DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([studentCode], |r| {
            Ok(BodyMetric {
                id: r.get(0)?,
                student_code: r.get(1)?,
                recorded_date: r.get(2)?,
                height_cm: r.get(3)?,
                weight_kg: r.get(4)?,
                age: r.get(5)?,
                visceral_fat: r.get(6)?,
                waist_cm: r.get(7)?,
                smm_kg: r.get(8)?,
                pbf_percent: r.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|x| x.ok()).collect())
}

// ---------------- بکاپ، بازیابی و ایمپورت امن اکسل ----------------
#[tauri::command]
fn create_backup(prefix: Option<String>, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let fname = create_backup_from_conn(&conn, &prefix.unwrap_or_else(|| "manual".into()))?;
    log_audit(&conn, &user.display_name, "بکاپ دستی", &fname, "");
    Ok(fname)
}

#[tauri::command]
fn list_backups(state: State<AppState>) -> std::result::Result<Vec<BackupInfo>, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let dir = backup_dir();
    let dir_str = dir.to_string_lossy().to_string();
    let mut items: Vec<(BackupInfo, std::time::SystemTime)> = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) == Some("db") {
                if let Ok(meta) = e.metadata() {
                    let fname = e.file_name().to_string_lossy().to_string();
                    let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    items.push((
                        BackupInfo {
                            filename: fname,
                            size_kb: (meta.len() + 1023) / 1024,
                            backup_dir: dir_str.clone(),
                        },
                        modified,
                    ));
                }
            }
        }
    }
    items.sort_by(|a, b| b.1.cmp(&a.1));
    Ok(items.into_iter().map(|(b, _)| b).collect())
}

#[tauri::command]
fn restore_backup(filename: String, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let safe = PathBuf::from(&filename)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .ok_or_else(|| "نام فایل معتبر نیست.".to_string())?;
    let src = backup_dir().join(&safe);
    if !src.exists() {
        return Err("فایل بکاپ پیدا نشد.".into());
    }

    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    let _ = create_backup_from_conn(&conn, "before_restore");

    *conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
    let target = db_path();
    let _ = fs::remove_file(format!("{}-wal", target.to_string_lossy()));
    let _ = fs::remove_file(format!("{}-shm", target.to_string_lossy()));

    fs::copy(&src, &target).map_err(|e| format!("خطا در بازیابی: {}", e))?;
    *conn = open_connection().map_err(|e| e.to_string())?;
    init_db(&conn).map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "بازیابی بکاپ", &safe, "");
    Ok(format!("بکاپ {} با موفقیت بازیابی شد.", safe))
}

#[tauri::command]
fn import_excel_bytes(bytes: Vec<u8>, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let cursor = Cursor::new(bytes);
    let mut wb = open_workbook_auto_from_rs(cursor).map_err(|e| format!("خطا در باز کردن فایل اکسل: {}", e))?;

    let mut conn = state.db.lock().map_err(|_| "DB lock error")?;
    let _ = create_backup_from_conn(&conn, "before_excel_import");
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let now = Local::now().format("%Y-%m-%d %H:%M").to_string();

    let mut st_cnt = 0;
    let mut sess_cnt = 0;

    if let Ok(range) = wb.worksheet_range("شاگردان") {
        let mut hdr_idx: Option<usize> = None;
        let mut cols: HashMap<String, usize> = HashMap::new();
        for (idx, row) in range.rows().enumerate() {
            let cells: Vec<String> = row.iter().map(|c| cell_to_str(Some(c))).collect();
            if cells.iter().any(|c| c == "کد شاگرد") {
                hdr_idx = Some(idx);
                for (ci, name) in cells.into_iter().enumerate() {
                    if !name.is_empty() {
                        cols.insert(name, ci);
                    }
                }
                break;
            }
        }
        if let Some(hi) = hdr_idx {
            for row in range.rows().skip(hi + 1) {
                let get = |name: &str| -> String {
                    cols.get(name)
                        .and_then(|&i| row.get(i))
                        .map(|c| cell_to_str(Some(c)))
                        .unwrap_or_default()
                };
                let code = get("کد شاگرد");
                if code.is_empty() {
                    continue;
                }
                let prog_raw = get("نوع برنامه");
                let prog = if prog_raw.is_empty() { "خصوصی".to_string() } else { prog_raw };
                let csess = normalize_digits(&get("تعداد جلسات")).parse::<i32>().unwrap_or(12);
                let cyc = normalize_digits(&get("دوره جاری")).parse::<i32>().unwrap_or(1);
                let pat = {
                    let p = get("الگوی حضور");
                    if p.is_empty() { "زوج".to_string() } else { p }
                };
                let time = normalize_slot(&get("ساعت شروع"));
                let gender_raw = get("جنسیت");
                let gender = if gender_raw.contains("خانم") || gender_raw.contains("زن") || gender_raw.eq_ignore_ascii_case("female") {
                    "female"
                } else {
                    "male"
                };
                let phone = normalize_digits(&get("شماره تماس"));
                let _ = tx.execute(
                    "INSERT INTO students (code, first_name, last_name, gender, phone, medical_notes, program_type, pattern, custom_days, default_time, current_cycle, cycle_sessions, status, created_at, archived_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'فعال', ?13, '')
                     ON CONFLICT(code) DO UPDATE SET
                        first_name = excluded.first_name,
                        last_name = excluded.last_name,
                        phone = excluded.phone,
                        medical_notes = excluded.medical_notes,
                        program_type = excluded.program_type,
                        pattern = excluded.pattern,
                        custom_days = excluded.custom_days,
                        default_time = excluded.default_time,
                        current_cycle = excluded.current_cycle,
                        cycle_sessions = excluded.cycle_sessions",
                    params![
                        code, get("نام"), get("نام خانوادگی"), gender, phone,
                        get("شرایط فیزیکی / بیماری / محدودیت"), prog, pat,
                        get("روزهای سفارشی"), time, cyc, csess, now
                    ],
                );
                st_cnt += 1;
            }
        }
    }

    if let Ok(range) = wb.worksheet_range("تاریخچه تمرین") {
        let mut hdr_idx: Option<usize> = None;
        let mut cols: HashMap<String, usize> = HashMap::new();
        for (idx, row) in range.rows().enumerate() {
            let cells: Vec<String> = row.iter().map(|c| cell_to_str(Some(c))).collect();
            if cells.iter().any(|c| c == "کد شاگرد") {
                hdr_idx = Some(idx);
                for (ci, name) in cells.into_iter().enumerate() {
                    if !name.is_empty() {
                        cols.insert(name, ci);
                    }
                }
                break;
            }
        }
        if let Some(hi) = hdr_idx {
            for row in range.rows().skip(hi + 1) {
                let get = |name: &str| -> String {
                    cols.get(name)
                        .and_then(|&i| row.get(i))
                        .map(|c| cell_to_str(Some(c)))
                        .unwrap_or_default()
                };
                let code = get("کد شاگرد");
                let dt_sh = normalize_digits(&get("تاریخ شمسی"));
                if code.is_empty() || !dt_sh.starts_with("14") {
                    continue;
                }
                let d = match parse_jalali_strict(&dt_sh) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                let dt_iso = d.format("%Y-%m-%d").to_string();
                let t_slot = normalize_slot(&get("ساعت"));
                let cyc = normalize_digits(&get("شماره دوره")).parse::<i32>().unwrap_or(1);
                let s_num = normalize_digits(&get("شماره جلسه")).parse::<i32>().unwrap_or(1);
                let att_raw = get("حضور");
                let att = match att_raw.as_str() {
                    "حاضر" | "غایب" | "لغو" => att_raw,
                    _ => "ثبت‌نشده".to_string(),
                };
                let sh_raw = normalize_digits(&get("شیفت"));
                let sh = sh_raw.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse::<i32>().unwrap_or(1).max(1);
                if let Ok(affected) = tx.execute(
                    "INSERT OR IGNORE INTO sessions (student_code, cycle_num, session_num, date_iso, date_shamsi, weekday, time_slot, shift, attendance)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![code, cyc, s_num, dt_iso, date_to_jalali_str(d), WEEKDAYS_FA[persian_weekday(d)], t_slot, sh, att],
                ) {
                    if affected > 0 {
                        sess_cnt += 1;
                    }
                }
            }
        }
    }

    log_audit(&tx, &user.display_name, "ایمپورت اکسل", "Excel", &format!("{} شاگرد، {} جلسه جدید", st_cnt, sess_cnt));
    tx.commit().map_err(|e| e.to_string())?;
    Ok(format!("ایمپورت امن انجام شد: {} شاگرد به‌روزرسانی و {} جلسه جدید ثبت شد (بدون تکرار).", st_cnt, sess_cnt))
}

// ---------------- گزارش‌های فردی و گزارش مدیریتی A4 ----------------
#[tauri::command]
fn save_and_open_report(
    studentCode: String,
    reportKind: Option<String>,
    fileName: String,
    htmlContent: String,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let kind = reportKind.unwrap_or_else(|| "body".into());

    if kind == "schedule" {
        if !user.can_manage_schedule && !user.can_export_reports {
            return Err("شما مجوز چاپ خلاصه جلسات را ندارید.".into());
        }
        ensure_student_basic(&conn, &user, &studentCode)?;
    } else {
        if !user.can_export_reports {
            return Err("شما مجوز خروجی گزارش بادی آنالیز را ندارید.".into());
        }
        ensure_student_full(&conn, &user, &studentCode)?;
    }

    let safe_name: String = fileName
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let path = reports_dir().join(safe_name);
    fs::write(&path, htmlContent).map_err(|e| format!("خطا در ذخیره گزارش: {}", e))?;
    let path_str = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &path_str])
            .spawn();
    }
    Ok(path_str)
}

#[tauri::command]
fn get_management_report_data(
    weekOffset: i64,
    state: State<AppState>,
) -> std::result::Result<MgmtReportData, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_export_reports && !user.can_manage_schedule {
        return Err("شما مجوز دریافت گزارش مدیریتی را ندارید.".into());
    }

    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let studio_cfg = load_studio_config(&conn);
    let max_cap = studio_cfg.max_capacity.clamp(1, 20);

    let today = Local::now().date_naive();
    let today_iso = today.format("%Y-%m-%d").to_string();
    let generated_at_shamsi = format!(
        "{} - {}",
        today_jalali_str(),
        Local::now().format("%H:%M")
    );

    let wd = persian_weekday(today) as i64;
    let week_start = today - Duration::days(wd) + Duration::days(weekOffset * 7);
    let week_end = week_start + Duration::days(5);
    let week_start_iso = week_start.format("%Y-%m-%d").to_string();
    let week_end_iso = week_end.format("%Y-%m-%d").to_string();
    let week_range = format!(
        "{} تا {}",
        date_to_jalali_str(week_start),
        date_to_jalali_str(week_end)
    );

    let mut hol_map: HashMap<String, String> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT date_iso, title FROM holidays WHERE date_iso BETWEEN ?1 AND ?2",
    ) {
        if let Ok(rows) = stmt.query_map(params![&week_start_iso, &week_end_iso], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }) {
            for (d, t) in rows.flatten() {
                hol_map.insert(d, t);
            }
        }
    }

    let gender_filter = build_gender_sql(&user, "st");
    let st_sql = format!(
        "SELECT st.code, st.first_name, st.last_name, st.gender, st.program_type, st.pattern, st.default_time, st.current_cycle, st.cycle_sessions
         FROM students st
         WHERE st.status != 'آرشیو' {}
         ORDER BY st.last_name ASC, st.first_name ASC",
        gender_filter
    );
    let mut st_stmt = conn.prepare(&st_sql).map_err(|e| e.to_string())?;
    let st_rows: Vec<(String, String, String, String, String, String, String, i32, i32)> = st_stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?,
                r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut students: Vec<MgmtStudentRow> = Vec::new();
    let mut male_count = 0;
    let mut female_count = 0;
    let mut private_count = 0;
    let mut public_count = 0;
    let mut overdue_count = 0;
    let mut renewing_week_count = 0;
    let mut last_two_count = 0;

    for (code, fname, lname, gender, prog, pattern, def_time, cur_cycle, cyc_sess) in st_rows {
        if gender == "female" {
            female_count += 1;
        } else {
            male_count += 1;
        }
        if prog.contains("خصوصی") {
            private_count += 1;
        } else {
            public_count += 1;
        }

        let attended_in_cycle: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE student_code = ?1 AND cycle_num = ?2 AND (attendance = 'حاضر' OR (attendance != 'لغو' AND attendance != 'غایب' AND date_iso < ?3))",
                params![&code, cur_cycle, &today_iso],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let remaining: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sessions WHERE student_code = ?1 AND cycle_num = ?2 AND attendance != 'لغو' AND date_iso >= ?3",
                params![&code, cur_cycle, &today_iso],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let (last_iso, last_shamsi): (String, String) = conn
            .query_row(
                "SELECT date_iso, date_shamsi FROM sessions
                 WHERE student_code = ?1 AND cycle_num = ?2 AND attendance != 'لغو'
                 ORDER BY date_iso DESC, id DESC LIMIT 1",
                params![&code, cur_cycle],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|_| (String::new(), "—".to_string()));

        let status_tag = if remaining == 0 {
            if !last_iso.is_empty() && last_iso >= week_start_iso && last_iso <= week_end_iso {
                renewing_week_count += 1;
                "تمدید این هفته".to_string()
            } else {
                overdue_count += 1;
                "عقب‌افتاده".to_string()
            }
        } else if !last_iso.is_empty() && last_iso >= week_start_iso && last_iso <= week_end_iso {
            renewing_week_count += 1;
            "تمدید این هفته".to_string()
        } else if remaining <= 2 {
            last_two_count += 1;
            "۲ جلسه آخر".to_string()
        } else {
            "فعال".to_string()
        };

        students.push(MgmtStudentRow {
            code,
            full_name: format!("{} {}", fname, lname).trim().to_string(),
            gender,
            program_type: prog,
            pattern,
            default_time: def_time,
            current_cycle: cur_cycle,
            cycle_sessions: cyc_sess,
            attended_in_cycle,
            remaining,
            last_session_shamsi: last_shamsi,
            status_tag,
        });
    }

    let rank = |t: &str| match t {
        "عقب‌افتاده" => 0,
        "تمدید این هفته" => 1,
        "۲ جلسه آخر" => 2,
        _ => 3,
    };
    students.sort_by(|a, b| {
        rank(&a.status_tag)
            .cmp(&rank(&b.status_tag))
            .then_with(|| a.last_session_shamsi.cmp(&b.last_session_shamsi))
    });

    let mut cell_labels: HashMap<(String, String), Vec<String>> = HashMap::new();
    let mut week_sessions_count = 0;
    let mut week_edu_count = 0;

    if let Ok(mut stmt) = conn.prepare(
        "SELECT s.date_iso, s.time_slot, s.shift, st.first_name, st.last_name, st.gender
         FROM sessions s
         JOIN students st ON st.code = s.student_code
         WHERE s.date_iso BETWEEN ?1 AND ?2 AND s.attendance != 'لغو'
         ORDER BY s.shift ASC",
    ) {
        if let Ok(rows) = stmt.query_map(params![&week_start_iso, &week_end_iso], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i32>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        }) {
            for (d_iso, slot, shift, fname, lname, gender) in rows.flatten() {
                week_sessions_count += 1;
                let lbl = if !user.can_see_gender(&gender) {
                    if gender == "female" {
                        format!("رزرو بانوان (ش{})", shift)
                    } else {
                        format!("رزرو آقایان (ش{})", shift)
                    }
                } else {
                    let short_name = if !lname.trim().is_empty() { lname } else { fname };
                    format!("{} (ش{})", short_name, shift)
                };
                cell_labels.entry((d_iso, slot)).or_default().push(lbl);
            }
        }
    }

    if let Ok(mut estmt) = conn.prepare(
        "SELECT date_iso, time_slot, shift, full_name
         FROM edu_bookings
         WHERE date_iso BETWEEN ?1 AND ?2
         ORDER BY shift ASC",
    ) {
        if let Ok(rows) = estmt.query_map(params![&week_start_iso, &week_end_iso], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i32>(2)?,
                r.get::<_, String>(3)?,
            ))
        }) {
            for (d_iso, slot, shift, full_name) in rows.flatten() {
                week_edu_count += 1;
                cell_labels
                    .entry((d_iso, slot))
                    .or_default()
                    .push(format!("آموزش: {} (ش{})", full_name, shift));
            }
        }
    }

    let mut days: Vec<MgmtCapacityDay> = Vec::new();
    let mut total_capacity_slots = 0;
    let mut used_capacity_slots = 0;

    for i in 0..6 {
        let d = week_start + Duration::days(i);
        let d_iso = d.format("%Y-%m-%d").to_string();
        let d_sh = date_to_jalali_str(d);
        let weekday = WEEKDAYS_FA[i as usize].to_string();
        let holiday = hol_map.get(&d_iso).cloned();
        let is_working_day = holiday.is_none();

        let mut day_slots: HashMap<String, MgmtSlotCell> = HashMap::new();
        for slot in &studio_cfg.slots {
            let labels = cell_labels
                .remove(&(d_iso.clone(), slot.clone()))
                .unwrap_or_default();
            let used = (labels.len() as i32).min(max_cap);
            let free = (max_cap - used).max(0);
            if is_working_day {
                total_capacity_slots += max_cap;
                used_capacity_slots += used;
            }
            day_slots.insert(
                slot.clone(),
                MgmtSlotCell { used, free, labels },
            );
        }

        days.push(MgmtCapacityDay {
            date_iso: d_iso,
            date_shamsi: d_sh,
            weekday,
            holiday,
            slots: day_slots,
        });
    }

    let occupancy_percent = if total_capacity_slots > 0 {
        ((used_capacity_slots as f64 / total_capacity_slots as f64) * 100.0).round() as i32
    } else {
        0
    };

    Ok(MgmtReportData {
        generated_at_shamsi,
        week_range,
        total_active: students.len() as i32,
        male_count,
        female_count,
        private_count,
        public_count,
        week_sessions_count,
        week_edu_count,
        total_capacity_slots,
        used_capacity_slots,
        occupancy_percent,
        overdue_count,
        renewing_week_count,
        last_two_count,
        slots: studio_cfg.slots,
        max_capacity: max_cap,
        days,
        students,
    })
}

#[tauri::command]
fn save_and_open_management_report(
    fileName: String,
    htmlContent: String,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_export_reports && !user.can_manage_schedule {
        return Err("شما مجوز خروجی گزارش مدیریتی را ندارید.".into());
    }

    let safe_name: String = fileName
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let final_name = if safe_name.ends_with(".html") {
        safe_name
    } else {
        "GymStudio_Management_Report.html".to_string()
    };

    let path = reports_dir().join(&final_name);
    fs::write(&path, htmlContent).map_err(|e| format!("خطا در ذخیره گزارش مدیریتی: {}", e))?;

    if let Ok(conn) = state.db.lock() {
        log_audit(&conn, &user.display_name, "خروجی گزارش مدیریتی", &final_name, "");
    }

    let path_str = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &path_str])
            .spawn();
    }
    Ok(path_str)
}

// ---------------- تنظیمات ماژول‌ها، استودیو و ماژول مالی ----------------
#[tauri::command]
fn get_module_settings(state: State<AppState>) -> std::result::Result<ModuleSettings, String> {
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    Ok(load_module_settings(&conn))
}

#[tauri::command]
fn update_module_settings(
    enableFinance: bool,
    enableExpenses: bool,
    state: State<AppState>,
) -> std::result::Result<ModuleSettings, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let cfg = ModuleSettings {
        enable_finance: enableFinance,
        enable_expenses: enableFinance && enableExpenses,
    };
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    save_module_settings(&conn, &cfg).map_err(|e| e.to_string())?;
    log_audit(
        &conn,
        &user.display_name,
        "تغییر تنظیمات ماژول‌ها",
        "ماژول مالی",
        &format!(
            "شهریه: {} | هزینه‌ها: {}",
            if cfg.enable_finance { "فعال" } else { "غیرفعال" },
            if cfg.enable_expenses { "فعال" } else { "غیرفعال" }
        ),
    );
    Ok(cfg)
}

#[tauri::command]
fn get_studio_config(state: State<AppState>) -> std::result::Result<StudioConfig, String> {
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    Ok(load_studio_config(&conn))
}

#[tauri::command]
fn save_studio_config_cmd(cfg: StudioConfig, state: State<AppState>) -> std::result::Result<StudioConfig, String> {
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let setup_done: bool = conn
        .query_row("SELECT value FROM settings WHERE key='setup_done'", [], |r| r.get::<_, String>(0))
        .map(|v| v == "1")
        .unwrap_or(false);
    if setup_done {
        let user = require_user(&state)?;
        require_system(&user)?;
    }
    save_studio_config(&conn, &cfg).map_err(|e| e.to_string())?;
    Ok(load_studio_config(&conn))
}
#[tauri::command]
fn is_setup_done(state: State<AppState>) -> bool {
    state
        .db
        .lock()
        .ok()
        .and_then(|conn| {
            conn.query_row("SELECT value FROM settings WHERE key='setup_done'", [], |r| {
                r.get::<_, String>(0)
            })
            .ok()
        })
        .map(|v| v == "1")
        .unwrap_or(false)
}
#[tauri::command]
fn setup_admin_pin(
    newPin: String,
    displayName: Option<String>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let pin = newPin.trim();
    if pin.len() < 4 {
        return Err("رمز عبور مدیر باید حداقل ۴ کاراکتر باشد.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let setup_done: bool = conn
        .query_row("SELECT value FROM settings WHERE key='setup_done'", [], |r| r.get::<_, String>(0))
        .map(|v| v == "1")
        .unwrap_or(false);
    if setup_done {
        let user = require_user(&state)?;
        if !user.is_superadmin {
            return Err("فقط مدیر اصلی می‌تواند رمز را تغییر دهد.".into());
        }
    }
    let dname = displayName
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("مدیریت و مربی اصلی");
    conn.execute(
        "UPDATE users SET password_hash=?1, display_name=?2 WHERE is_superadmin=1",
        params![hash_pin(pin), dname],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('setup_done', '1')",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok("رمز عبور مدیر اصلی با موفقیت ثبت شد.".into())
}

#[tauri::command]
fn import_holidays_text(rawText: String, state: State<AppState>) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_holidays {
        return Err("شما مجوز مدیریت تعطیلات را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let mut added = 0;
    for line in rawText.lines() {
        let clean = line.trim();
        if clean.is_empty() {
            continue;
        }
        let parts: Vec<&str> = clean.splitn(2, |c| c == ',' || c == '،' || c == '-' || c == '|').collect();
        if parts.is_empty() {
            continue;
        }
        if let Ok(d) = parse_jalali_strict(parts[0].trim()) {
            let iso = d.format("%Y-%m-%d").to_string();
            let sh = date_to_jalali_str(d);
            let title = parts.get(1).map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("تعطیل رسمی");
            if conn.execute(
                "INSERT OR REPLACE INTO holidays (date_iso, date_shamsi, title) VALUES (?1, ?2, ?3)",
                params![iso, sh, title],
            ).is_ok() {
                added += 1;
            }
        }
    }
    if added == 0 {
        return Err("هیچ تاریخ معتبری پیدا نشد. فرمت صحیح هر خط: 1406/01/01,عید نوروز".into());
    }
    log_audit(&conn, &user.display_name, "ایمپورت گروهی تعطیلات", &format!("{} مورد", added), "");
    Ok(format!("{} روز تعطیل با موفقیت به تقویم اضافه شد.", added))
}

#[tauri::command]
fn add_tuition_payment(
    studentCode: String,
    cycleNum: Option<i32>,
    totalAmount: i64,
    discountAmount: Option<i64>,
    paidAmount: i64,
    paymentMethod: String,
    paidDate: Option<String>,
    dueDate: Option<String>,
    notes: Option<String>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_system && !user.can_manage_students {
        return Err("شما مجوز ثبت شهریه و پرداخت را ندارید.".into());
    }
    if totalAmount < 0 || paidAmount < 0 {
        return Err("مبالغ نمی‌توانند منفی باشند.".into());
    }
    let disc = discountAmount.unwrap_or(0).max(0);
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &studentCode)?;

    let cur_cycle: i32 = match cycleNum {
        Some(c) if c > 0 => c,
        _ => conn
            .query_row(
                "SELECT current_cycle FROM students WHERE code=?1",
                [&studentCode],
                |r| r.get(0),
            )
            .unwrap_or(1),
    };

    let p_date = match paidDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => today_jalali_str(),
    };
    let d_date = match dueDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => String::new(),
    };
    let method = if paymentMethod.trim().is_empty() {
        "کارت‌خوان".to_string()
    } else {
        paymentMethod.trim().to_string()
    };
    let created = format!("{} {}", today_jalali_str(), Local::now().format("%H:%M"));

    conn.execute(
        "INSERT INTO tuition_payments (student_code, cycle_num, total_amount, discount_amount, paid_amount, payment_method, paid_date, due_date, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            studentCode,
            cur_cycle,
            totalAmount,
            disc,
            paidAmount,
            method,
            p_date,
            d_date,
            notes.unwrap_or_default().trim(),
            created
        ],
    )
    .map_err(|e| e.to_string())?;

    let rem = (totalAmount - disc - paidAmount).max(0);
    log_audit(
        &conn,
        &user.display_name,
        "ثبت شهریه",
        &studentCode,
        &format!("پرداختی: {} | مانده: {} ({})", paidAmount, rem, method),
    );
    Ok(if rem > 0 {
        format!("شهریه ثبت شد (مانده بدهی: {} تومان).", rem)
    } else {
        "شهریه با موفقیت و به صورت تسویه کامل ثبت شد.".into()
    })
}

#[tauri::command]
fn pay_tuition_installment(
    paymentId: i64,
    addAmount: i64,
    paymentMethod: String,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_system && !user.can_manage_students {
        return Err("شما مجوز ثبت تسویه قسط را ندارید.".into());
    }
    if addAmount <= 0 {
        return Err("مبلغ پرداختی باید بیشتر از صفر باشد.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let (code, total, disc, paid, old_notes): (String, i64, i64, i64, String) = conn
        .query_row(
            "SELECT student_code, total_amount, discount_amount, paid_amount, notes FROM tuition_payments WHERE id=?1",
            [paymentId],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| "رکورد شهریه پیدا نشد.")?;
    ensure_student_basic(&conn, &user, &code)?;

    let new_paid = paid + addAmount;
    let new_rem = (total - disc - new_paid).max(0);
    let today = today_jalali_str();
    let method = if paymentMethod.trim().is_empty() {
        "کارت‌خوان"
    } else {
        paymentMethod.trim()
    };
    let append_note = format!("قسط {} تومان ({} - {})", addAmount, method, today);
    let new_notes = if old_notes.trim().is_empty() {
        append_note
    } else {
        format!("{} | {}", old_notes.trim(), append_note)
    };

    conn.execute(
        "UPDATE tuition_payments SET paid_amount=?1, payment_method=?2, paid_date=?3, notes=?4 WHERE id=?5",
        params![new_paid, method, today, new_notes, paymentId],
    )
    .map_err(|e| e.to_string())?;

    log_audit(
        &conn,
        &user.display_name,
        "تسویه قسط شهریه",
        &code,
        &format!("افزودن {} تومان | مانده جدید: {}", addAmount, new_rem),
    );
    Ok(if new_rem == 0 {
        "مانده بدهی با موفقیت به طور کامل تسویه شد.".into()
    } else {
        format!("قسط ثبت شد؛ مانده جدید: {} تومان.", new_rem)
    })
}

#[tauri::command]
fn delete_tuition_payment(id: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let code: String = conn
        .query_row("SELECT student_code FROM tuition_payments WHERE id=?1", [id], |r| r.get(0))
        .unwrap_or_default();
    conn.execute("DELETE FROM tuition_payments WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "حذف رکورد شهریه", &code, &format!("ID: {}", id));
    Ok(())
}

#[tauri::command]
fn get_student_tuition(
    studentCode: String,
    state: State<AppState>,
) -> std::result::Result<Vec<TuitionRecordDto>, String> {
    let user = require_user(&state)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    ensure_student_basic(&conn, &user, &studentCode)?;

    let mut stmt = conn
        .prepare(
            "SELECT t.id, t.student_code, st.first_name || ' ' || st.last_name, t.cycle_num,
                    t.total_amount, t.discount_amount, t.paid_amount, t.payment_method,
                    t.paid_date, t.due_date, t.notes, t.created_at
             FROM tuition_payments t
             JOIN students st ON st.code = t.student_code
             WHERE t.student_code = ?1
             ORDER BY t.paid_date DESC, t.id DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([&studentCode], |r| {
            let total: i64 = r.get(4)?;
            let disc: i64 = r.get(5)?;
            let paid: i64 = r.get(6)?;
            Ok(TuitionRecordDto {
                id: r.get(0)?,
                student_code: r.get(1)?,
                student_name: r.get(2)?,
                cycle_num: r.get(3)?,
                total_amount: total,
                discount_amount: disc,
                paid_amount: paid,
                remaining_amount: (total - disc - paid).max(0),
                payment_method: r.get(7)?,
                paid_date: r.get(8)?,
                due_date: r.get(9)?,
                notes: r.get(10)?,
                created_at: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?;

    Ok(rows.filter_map(|x| x.ok()).collect())
}

#[tauri::command]
fn add_gym_expense(
    title: String,
    category: String,
    amount: i64,
    expenseDate: Option<String>,
    paymentMethod: String,
    notes: Option<String>,
    state: State<AppState>,
) -> std::result::Result<String, String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    if title.trim().is_empty() || amount <= 0 {
        return Err("عنوان هزینه و مبلغ معتبر الزامی است.".into());
    }
    let dt = match expenseDate.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => date_to_jalali_str(parse_jalali_strict(s)?),
        None => today_jalali_str(),
    };
    let cat = if category.trim().is_empty() { "عمومی" } else { category.trim() };
    let method = if paymentMethod.trim().is_empty() { "کارت‌به‌کارت" } else { paymentMethod.trim() };
    let created = format!("{} {}", today_jalali_str(), Local::now().format("%H:%M"));

    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    conn.execute(
        "INSERT INTO gym_expenses (title, category, amount, expense_date, payment_method, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![title.trim(), cat, amount, dt, method, notes.unwrap_or_default().trim(), created],
    )
    .map_err(|e| e.to_string())?;

    log_audit(&conn, &user.display_name, "ثبت هزینه باشگاه", title.trim(), &format!("{} تومان", amount));
    Ok("هزینه با موفقیت ثبت شد.".into())
}

#[tauri::command]
fn delete_gym_expense(id: i64, state: State<AppState>) -> std::result::Result<(), String> {
    let user = require_user(&state)?;
    require_system(&user)?;
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    conn.execute("DELETE FROM gym_expenses WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    log_audit(&conn, &user.display_name, "حذف هزینه باشگاه", &format!("ID: {}", id), "");
    Ok(())
}

#[tauri::command]
fn get_finance_summary(
    monthPrefix: Option<String>,
    state: State<AppState>,
) -> std::result::Result<FinanceSummaryDto, String> {
    let user = require_user(&state)?;
    if !user.is_superadmin && !user.can_manage_system && !user.can_manage_students {
        return Err("شما مجوز مشاهده گزارش مالی را ندارید.".into());
    }
    let conn = state.db.lock().map_err(|_| "DB lock error")?;
    let gender_cond = build_gender_sql(&user, "st");
    let mp = monthPrefix.unwrap_or_default().trim().to_string();
    let like_pat = format!("{}%", mp);

    let p_sql = format!(
        "SELECT t.id, t.student_code, st.first_name || ' ' || st.last_name, t.cycle_num,
                t.total_amount, t.discount_amount, t.paid_amount, t.payment_method,
                t.paid_date, t.due_date, t.notes, t.created_at
         FROM tuition_payments t
         JOIN students st ON st.code = t.student_code
         WHERE (?1 = '' OR t.paid_date LIKE ?2) {}
         ORDER BY t.paid_date DESC, t.id DESC",
        gender_cond
    );
    let mut pstmt = conn.prepare(&p_sql).map_err(|e| e.to_string())?;
    let payments: Vec<TuitionRecordDto> = pstmt
        .query_map(params![&mp, &like_pat], |r| {
            let total: i64 = r.get(4)?;
            let disc: i64 = r.get(5)?;
            let paid: i64 = r.get(6)?;
            Ok(TuitionRecordDto {
                id: r.get(0)?,
                student_code: r.get(1)?,
                student_name: r.get(2)?,
                cycle_num: r.get(3)?,
                total_amount: total,
                discount_amount: disc,
                paid_amount: paid,
                remaining_amount: (total - disc - paid).max(0),
                payment_method: r.get(7)?,
                paid_date: r.get(8)?,
                due_date: r.get(9)?,
                notes: r.get(10)?,
                created_at: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let mut total_income = 0i64;
    let mut pos_total = 0i64;
    let mut card_transfer_total = 0i64;
    let mut cash_total = 0i64;
    for p in &payments {
        total_income += p.paid_amount;
        if p.payment_method.contains("کارت‌خوان") {
            pos_total += p.paid_amount;
        } else if p.payment_method.contains("کارت") {
            card_transfer_total += p.paid_amount;
        } else {
            cash_total += p.paid_amount;
        }
    }

    let d_sql = format!(
        "SELECT t.id, t.student_code, st.first_name || ' ' || st.last_name, t.cycle_num,
                t.total_amount, t.discount_amount, t.paid_amount, t.payment_method,
                t.paid_date, t.due_date, t.notes, t.created_at
         FROM tuition_payments t
         JOIN students st ON st.code = t.student_code
         WHERE (t.total_amount - t.discount_amount - t.paid_amount) > 0 {}
         ORDER BY t.due_date ASC, t.id DESC",
        gender_cond
    );
    let mut dstmt = conn.prepare(&d_sql).map_err(|e| e.to_string())?;
    let debtors: Vec<TuitionRecordDto> = dstmt
        .query_map([], |r| {
            let total: i64 = r.get(4)?;
            let disc: i64 = r.get(5)?;
            let paid: i64 = r.get(6)?;
            Ok(TuitionRecordDto {
                id: r.get(0)?,
                student_code: r.get(1)?,
                student_name: r.get(2)?,
                cycle_num: r.get(3)?,
                total_amount: total,
                discount_amount: disc,
                paid_amount: paid,
                remaining_amount: (total - disc - paid).max(0),
                payment_method: r.get(7)?,
                paid_date: r.get(8)?,
                due_date: r.get(9)?,
                notes: r.get(10)?,
                created_at: r.get(11)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let total_debt: i64 = debtors.iter().map(|d| d.remaining_amount).sum();

    let mut estmt = conn
        .prepare(
            "SELECT id, title, category, amount, expense_date, payment_method, notes, created_at
             FROM gym_expenses
             WHERE (?1 = '' OR expense_date LIKE ?2)
             ORDER BY expense_date DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let expenses: Vec<GymExpenseDto> = estmt
        .query_map(params![&mp, &like_pat], |r| {
            Ok(GymExpenseDto {
                id: r.get(0)?,
                title: r.get(1)?,
                category: r.get(2)?,
                amount: r.get(3)?,
                expense_date: r.get(4)?,
                payment_method: r.get(5)?,
                notes: r.get(6)?,
                created_at: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let total_expenses: i64 = expenses.iter().map(|e| e.amount).sum();

    Ok(FinanceSummaryDto {
        total_income,
        total_debt,
        total_expenses,
        net_profit: total_income - total_expenses,
        pos_total,
        card_transfer_total,
        cash_total,
        debtors_count: debtors.len() as i32,
        payments,
        debtors,
        expenses,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let conn = open_connection().expect("failed to open sqlite db");
    init_db(&conn).expect("failed to initialize db");
    let _ = create_backup_from_conn(&conn, "startup");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            db: Mutex::new(conn),
            current_user: Mutex::new(None),
            login_guard: Mutex::new(FailedLoginState {
                count: 0,
                locked_until: None,
            }),
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let state = window.state::<AppState>();
                if let Ok(conn) = state.db.lock() {
                    let _ = create_backup_from_conn(&conn, "on_exit");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_today_jalali,
            check_clock_status,
            list_login_users,
            login,
            logout,
            list_users,
            save_user,
            delete_user,
            get_audit_logs,
            get_dashboard,
            get_calendar_week,
            list_students,
            preview_schedule,
            add_student,
            update_student,
            archive_student,
            delete_student,
            get_student_schedule,
            renew_student,
            bulk_reschedule,
            add_single_session,
            delete_session,
            preview_freeze,
            apply_freeze,
            add_edu_booking,
            delete_edu_booking,
            mark_attendance,
            list_holidays,
            add_holiday,
            delete_holiday,
            reset_default_holidays,
            get_workout_plans,
            save_workout_plan,
            activate_workout_plan,
            delete_workout_plan,
            add_workout_batch,
            add_workout_log,
            delete_workout_log,
            get_workout_logs,
            add_body_metric,
            delete_body_metric,
            get_body_metrics,
            create_backup,
            list_backups,
            restore_backup,
            import_excel_bytes,
            save_and_open_report,
            get_management_report_data,
            save_and_open_management_report,
            get_module_settings,
            update_module_settings,
            get_studio_config,
            save_studio_config_cmd,
            setup_admin_pin,
	      is_setup_done,
            import_holidays_text,
            add_tuition_payment,
            pay_tuition_installment,
            delete_tuition_payment,
            get_student_tuition,
            add_gym_expense,
            delete_gym_expense,
            get_finance_summary
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}