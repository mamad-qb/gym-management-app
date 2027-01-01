use crate::models::{PlannedSession, ScheduleConflict, SchedulePreview, SkippedHoliday};
use calamine::Data;
use chrono::{Datelike, Duration, Local, NaiveDate};
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use rusqlite::{params, Connection, Result};
use sha2::Sha256;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;

pub const SLOTS: [&str; 9] = [
    "08:00", "09:30", "11:00", "12:30", "14:00", "15:30", "17:00", "18:30", "20:00",
];
pub const WEEKDAYS_FA: [&str; 7] = [
    "شنبه",
    "یکشنبه",
    "دوشنبه",
    "سه‌شنبه",
    "چهارشنبه",
    "پنجشنبه",
    "جمعه",
];

// ---------------- تبدیل اعداد فارسی/عربی به انگلیسی ----------------
pub fn normalize_digits(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '۰' | '٠' => '0',
            '۱' | '١' => '1',
            '۲' | '٢' => '2',
            '۳' | '٣' => '3',
            '۴' | '٤' => '4',
            '۵' | '٥' => '5',
            '۶' | '٦' => '6',
            '۷' | '٧' => '7',
            '۸' | '٨' => '8',
            '۹' | '٩' => '9',
            '٫' => '.',
            _ => c,
        })
        .collect()
}

// ---------------- امنیت رمزها (PBKDF2-HMAC-SHA256) ----------------
pub fn hash_pin(pin: &str) -> String {
    let clean = normalize_digits(pin.trim());
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let mut dk = [0u8; 32];
    pbkdf2_hmac::<Sha256>(clean.as_bytes(), &salt, 100_000, &mut dk);
    format!("{}${}", hex::encode(salt), hex::encode(dk))
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_pin(pin: &str, stored: &str) -> bool {
    let clean = normalize_digits(pin.trim());
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 2 {
        return false;
    }
    let salt = match hex::decode(parts[0]) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let expected = match hex::decode(parts[1]) {
        Ok(d) => d,
        Err(_) => return false,
    };
    let mut dk = [0u8; 32];
    pbkdf2_hmac::<Sha256>(clean.as_bytes(), &salt, 100_000, &mut dk);
    ct_eq(&dk, &expected)
}

// ---------------- تبدیل میلادی ↔ شمسی ----------------
pub fn gregorian_to_jalali(gy: i32, gm: u32, gd: u32) -> (i32, u32, u32) {
    let g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    let gy2 = if gm > 2 { gy + 1 } else { gy };
    let mut days = 355666 + (365 * gy) + ((gy2 + 3) / 4) - ((gy2 + 99) / 100) + ((gy2 + 399) / 400)
        + gd as i32
        + g_d_m[(gm - 1) as usize];
    let mut jy = -1595 + (33 * (days / 12053));
    days %= 12053;
    jy += 4 * (days / 1461);
    days %= 1461;
    if days > 365 {
        jy += (days - 1) / 365;
        days = (days - 1) % 365;
    }
    let (jm, jd) = if days < 186 {
        (1 + (days / 31), 1 + (days % 31))
    } else {
        (7 + ((days - 186) / 30), 1 + ((days - 186) % 30))
    };
    (jy, jm as u32, jd as u32)
}

pub fn jalali_to_gregorian(mut jy: i32, jm: u32, jd: u32) -> (i32, u32, u32) {
    jy += 1595;
    let mut days = -355668
        + (365 * jy)
        + ((jy / 33) * 8)
        + (((jy % 33) + 3) / 4)
        + jd as i32
        + if jm < 7 {
            (jm as i32 - 1) * 31
        } else {
            ((jm as i32 - 7) * 30) + 186
        };
    let mut gy = 400 * (days / 146097);
    days %= 146097;
    if days > 36524 {
        days -= 1;
        gy += 100 * (days / 36524);
        days %= 36524;
        if days >= 365 {
            days += 1;
        }
    }
    gy += 4 * (days / 1461);
    days %= 1461;
    if days > 365 {
        gy += (days - 1) / 365;
        days = (days - 1) % 365;
    }
    let mut gd = days + 1;
    let is_leap = (gy % 4 == 0 && gy % 100 != 0) || (gy % 400 == 0);
    let sal_a = [
        0,
        31,
        if is_leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut gm = 1;
    while gm <= 12 && gd > sal_a[gm] {
        gd -= sal_a[gm];
        gm += 1;
    }
    (gy, gm as u32, gd as u32)
}

pub fn date_to_jalali_str(d: NaiveDate) -> String {
    let (jy, jm, jd) = gregorian_to_jalali(d.year(), d.month(), d.day());
    format!("{:04}/{:02}/{:02}", jy, jm, jd)
}

pub fn today_jalali_str() -> String {
    date_to_jalali_str(Local::now().date_naive())
}

pub fn parse_jalali_strict(s: &str) -> std::result::Result<NaiveDate, String> {
    let clean = normalize_digits(s).trim().replace('-', "/");
    let parts: Vec<i32> = clean
        .split('/')
        .filter_map(|x| x.trim().parse::<i32>().ok())
        .collect();
    if parts.len() != 3
        || parts[0] < 1350
        || parts[0] > 1450
        || parts[1] < 1
        || parts[1] > 12
        || parts[2] < 1
        || parts[2] > 31
    {
        return Err("فرمت تاریخ شمسی معتبر نیست (مثال صحیح: 1405/10/03)".into());
    }
    let (gy, gm, gd) = jalali_to_gregorian(parts[0], parts[1] as u32, parts[2] as u32);
    NaiveDate::from_ymd_opt(gy, gm, gd).ok_or_else(|| "تاریخ شمسی معتبر نیست.".into())
}

pub fn parse_jalali_or_today(s: &str) -> std::result::Result<NaiveDate, String> {
    if s.trim().is_empty() {
        Ok(Local::now().date_naive())
    } else {
        parse_jalali_strict(s)
    }
}

pub fn persian_weekday(d: NaiveDate) -> usize {
    match d.weekday() {
        chrono::Weekday::Sat => 0,
        chrono::Weekday::Sun => 1,
        chrono::Weekday::Mon => 2,
        chrono::Weekday::Tue => 3,
        chrono::Weekday::Wed => 4,
        chrono::Weekday::Thu => 5,
        chrono::Weekday::Fri => 6,
    }
}

#[allow(dead_code)]
pub fn is_private_type(prog: &str) -> bool {
    prog.contains("خصوصی")
}

pub fn normalize_slot(val: &str) -> String {
    let norm = normalize_digits(val);
    let s = norm.trim();
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() >= 2 {
        if let (Ok(h), Ok(m)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
            if h < 24 && m < 60 {
                return format!("{:02}:{:02}", h, m);
            }
        }
    }
    "08:00".to_string()
}

pub fn allowed_weekdays(pattern: &str, custom_days: &str) -> HashSet<usize> {
    if pattern == "زوج" {
        return [0, 2, 4].into_iter().collect();
    }
    if pattern == "فرد" {
        return [1, 3, 5].into_iter().collect();
    }
    let mut set = HashSet::new();
    for (idx, name) in WEEKDAYS_FA.iter().enumerate() {
        if custom_days.contains(name) {
            set.insert(idx);
        }
    }
    if set.is_empty() {
        [0, 2, 4].into_iter().collect()
    } else {
        set
    }
}

// ---------------- مسیرها، اتصال WAL و بکاپ یکپارچه VACUUM INTO ----------------
pub fn app_data_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    let dir = PathBuf::from(base).join("GymManagementAppData");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn db_path() -> PathBuf {
    app_data_dir().join("gym_studio_v1.db")
}

pub fn backup_dir() -> PathBuf {
    let dir = app_data_dir().join("backups");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn reports_dir() -> PathBuf {
    let base = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    let dir = PathBuf::from(base).join("Desktop").join("GymStudio_Reports");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn open_connection() -> Result<Connection> {
    let conn = Connection::open(db_path())?;
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
        ",
    )?;
    Ok(conn)
}

pub fn create_backup_from_conn(conn: &Connection, prefix: &str) -> std::result::Result<String, String> {
    let dir = backup_dir();
    let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
    let mut fname = format!("{}_{}.db", prefix, stamp);
    let mut dst = dir.join(&fname);
    let mut counter = 1;
    while dst.exists() {
        fname = format!("{}_{}_{}.db", prefix, stamp, counter);
        dst = dir.join(&fname);
        counter += 1;
    }

    let dst_str = dst.to_string_lossy().to_string();
    conn.execute("VACUUM INTO ?1", [&dst_str])
        .map_err(|e| format!("خطا در ایجاد بکاپ یکپارچه: {}", e))?;

    if let Ok(entries) = fs::read_dir(&dir) {
        let mut files: Vec<(PathBuf, std::time::SystemTime)> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) == Some("db") {
                    let m = e.metadata().ok()?.modified().ok()?;
                    Some((p, m))
                } else {
                    None
                }
            })
            .collect();
        files.sort_by(|a, b| b.1.cmp(&a.1));
        for (old_path, _) in files.into_iter().skip(30) {
            let _ = fs::remove_file(old_path);
        }
    }
    Ok(fname)
}

pub fn log_audit(conn: &Connection, actor: &str, action: &str, target: &str, details: &str) {
    let now = format!(
        "{} {}",
        today_jalali_str(),
        Local::now().format("%H:%M")
    );
    let _ = conn.execute(
        "INSERT INTO audit_log (actor_name, action, target, details, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![actor, action, target, details, now],
    );
}

// ---------------- تعطیلات رسمی ایران (۱۴۰۵ تا ۱۴۰۷) ----------------
const DEFAULT_HOLIDAYS: [(&str, &str); 59] = [
    ("1405/10/02", "ولادت حضرت علی (ع) و روز پدر"),
    ("1405/10/16", "مبعث حضرت رسول اکرم (ص)"),
    ("1405/11/04", "ولادت حضرت قائم (عج) و نیمه شعبان"),
    ("1405/11/22", "پیروزی انقلاب اسلامی"),
    ("1405/12/09", "شهادت حضرت علی (ع)"),
    ("1405/12/19", "عید سعید فطر"),
    ("1405/12/20", "تعطیل عید سعید فطر"),
    ("1405/12/29", "روز ملی شدن صنعت نفت"),
    ("1406/01/01", "آغاز نوروز"),
    ("1406/01/02", "عید نوروز"),
    ("1406/01/03", "عید نوروز"),
    ("1406/01/04", "عید نوروز"),
    ("1406/01/12", "روز جمهوری اسلامی"),
    ("1406/01/13", "روز طبیعت"),
    ("1406/01/14", "شهادت امام جعفر صادق (ع)"),
    ("1406/02/27", "عید سعید قربان"),
    ("1406/03/04", "عید سعید غدیر خم"),
    ("1406/03/14", "رحلت امام خمینی (ره)"),
    ("1406/03/15", "قیام ۱۵ خرداد"),
    ("1406/03/24", "تاسوعای حسینی"),
    ("1406/03/25", "عاشورای حسینی"),
    ("1406/05/03", "اربعین حسینی"),
    ("1406/05/11", "رحلت رسول اکرم (ص) و شهادت امام حسن (ع)"),
    ("1406/05/12", "شهادت امام رضا (ع)"),
    ("1406/05/20", "شهادت امام حسن عسکری (ع)"),
    ("1406/05/29", "میلاد رسول اکرم (ص) و امام صادق (ع)"),
    ("1406/08/11", "شهادت حضرت فاطمه زهرا (س)"),
    ("1406/09/21", "ولادت حضرت علی (ع) و روز پدر"),
    ("1406/10/05", "مبعث حضرت رسول اکرم (ص)"),
    ("1406/10/23", "ولادت حضرت قائم (عج) و نیمه شعبان"),
    ("1406/11/22", "پیروزی انقلاب اسلامی"),
    ("1406/11/28", "شهادت حضرت علی (ع)"),
    ("1406/12/08", "عید سعید فطر"),
    ("1406/12/09", "تعطیل عید سعید فطر"),
    ("1406/12/29", "روز ملی شدن صنعت نفت"),
    ("1407/01/01", "آغاز نوروز"),
    ("1407/01/02", "عید نوروز"),
    ("1407/01/03", "عید نوروز / شهادت امام جعفر صادق (ع)"),
    ("1407/01/04", "عید نوروز"),
    ("1407/01/12", "روز جمهوری اسلامی"),
    ("1407/01/13", "روز طبیعت"),
    ("1407/02/17", "عید سعید قربان"),
    ("1407/02/25", "عید سعید غدیر خم"),
    ("1407/03/14", "رحلت امام خمینی (ره) / تاسوعا"),
    ("1407/03/15", "قیام ۱۵ خرداد / عاشورا"),
    ("1407/04/24", "اربعین حسینی"),
    ("1407/05/01", "رحلت رسول اکرم (ص) و شهادت امام حسن (ع)"),
    ("1407/05/02", "شهادت امام رضا (ع)"),
    ("1407/05/10", "شهادت امام حسن عسکری (ع)"),
    ("1407/05/19", "میلاد رسول اکرم (ص)"),
    ("1407/08/01", "شهادت حضرت فاطمه زهرا (س)"),
    ("1407/09/11", "ولادت حضرت علی (ع)"),
    ("1407/09/25", "مبعث حضرت رسول اکرم (ص)"),
    ("1407/11/18", "شهادت حضرت علی (ع)"),
    ("1407/11/22", "پیروزی انقلاب اسلامی"),
    ("1407/11/27", "عید سعید فطر"),
    ("1407/11/28", "تعطیل عید سعید فطر"),
    ("1407/12/21", "شهادت امام جعفر صادق (ع)"),
    ("1407/12/29", "روز ملی شدن صنعت نفت"),
];

pub fn seed_holidays(conn: &Connection) {
    for (j, title) in DEFAULT_HOLIDAYS.iter() {
        if let Ok(d) = parse_jalali_strict(j) {
            let iso = d.format("%Y-%m-%d").to_string();
            let _ = conn.execute(
                "INSERT OR IGNORE INTO holidays (date_iso, date_shamsi, title) VALUES (?1, ?2, ?3)",
                params![iso, j, title],
            );
        }
    }
}

fn ensure_column(conn: &Connection, table: &str, col: &str, definition: &str) {
    let mut exists = false;
    if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({})", table)) {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
            for name in rows.flatten() {
                if name == col {
                    exists = true;
                    break;
                }
            }
        }
    }
    if !exists {
        let _ = conn.execute(
            &format!("ALTER TABLE {} ADD COLUMN {} {}", table, col, definition),
            [],
        );
    }
}

pub fn init_db(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            is_superadmin INTEGER NOT NULL DEFAULT 0,
            is_active INTEGER NOT NULL DEFAULT 1,
            male_access TEXT NOT NULL DEFAULT 'none',
            female_access TEXT NOT NULL DEFAULT 'none',
            can_manage_students INTEGER NOT NULL DEFAULT 1,
            can_manage_schedule INTEGER NOT NULL DEFAULT 1,
            can_manage_body INTEGER NOT NULL DEFAULT 0,
            can_manage_workouts INTEGER NOT NULL DEFAULT 0,
            can_export_reports INTEGER NOT NULL DEFAULT 0,
            can_manage_holidays INTEGER NOT NULL DEFAULT 0,
            can_manage_system INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_name TEXT NOT NULL,
            action TEXT NOT NULL,
            target TEXT DEFAULT '',
            details TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS holidays (
            date_iso TEXT PRIMARY KEY,
            date_shamsi TEXT NOT NULL,
            title TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS students (
            code TEXT PRIMARY KEY,
            first_name TEXT NOT NULL,
            last_name TEXT NOT NULL,
            gender TEXT NOT NULL DEFAULT 'male',
            phone TEXT DEFAULT '',
            age INTEGER DEFAULT 0,
            height_cm REAL DEFAULT 0,
            base_weight_kg REAL DEFAULT 0,
            medical_notes TEXT DEFAULT '',
            program_type TEXT DEFAULT 'خصوصی',
            pattern TEXT DEFAULT 'زوج',
            custom_days TEXT DEFAULT '',
            include_holidays INTEGER NOT NULL DEFAULT 0,
            default_time TEXT DEFAULT '08:00',
            shift_pref TEXT DEFAULT 'auto',
            current_cycle INTEGER DEFAULT 1,
            cycle_sessions INTEGER DEFAULT 12,
            status TEXT DEFAULT 'فعال',
            created_at TEXT DEFAULT '',
            archived_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            cycle_num INTEGER NOT NULL,
            session_num INTEGER NOT NULL,
            date_iso TEXT NOT NULL,
            date_shamsi TEXT NOT NULL,
            weekday TEXT NOT NULL,
            time_slot TEXT NOT NULL,
            shift INTEGER NOT NULL CHECK(shift >= 1),
            attendance TEXT DEFAULT 'ثبت‌نشده',
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS edu_bookings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            full_name TEXT NOT NULL,
            phone TEXT DEFAULT '',
            date_iso TEXT NOT NULL,
            date_shamsi TEXT NOT NULL,
            weekday TEXT NOT NULL,
            time_slot TEXT NOT NULL,
            shift INTEGER NOT NULL DEFAULT 2 CHECK(shift >= 1),
            notes TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS workout_plans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            title TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS workout_plan_days (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            plan_id INTEGER NOT NULL,
            day_order INTEGER NOT NULL,
            title TEXT NOT NULL,
            FOREIGN KEY (plan_id) REFERENCES workout_plans(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS workout_plan_exercises (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            day_id INTEGER NOT NULL,
            ex_order INTEGER NOT NULL,
            exercise_name TEXT NOT NULL,
            target_sets INTEGER NOT NULL DEFAULT 3,
            target_reps TEXT NOT NULL DEFAULT '10',
            notes TEXT DEFAULT '',
            FOREIGN KEY (day_id) REFERENCES workout_plan_days(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS workout_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            log_date TEXT NOT NULL,
            exercise TEXT NOT NULL,
            sets INTEGER NOT NULL,
            reps INTEGER NOT NULL,
            weight REAL NOT NULL,
            rir_tag TEXT DEFAULT 'استاندارد',
            plan_id INTEGER,
            plan_day_id INTEGER,
            notes TEXT DEFAULT '',
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS body_metrics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            recorded_date TEXT NOT NULL,
            height_cm REAL DEFAULT 0,
            weight_kg REAL DEFAULT 0,
            age INTEGER DEFAULT 0,
            visceral_fat REAL DEFAULT 0,
            waist_cm REAL DEFAULT 0,
            smm_kg REAL DEFAULT 0,
            pbf_percent REAL DEFAULT 0,
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS freeze_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            start_date_shamsi TEXT NOT NULL,
            end_date_shamsi TEXT NOT NULL,
            freeze_days INTEGER NOT NULL,
            shifted_sessions INTEGER NOT NULL,
            reason TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        ",
    )?;

    ensure_column(conn, "students", "archived_at", "TEXT DEFAULT ''");
    ensure_column(conn, "students", "age", "INTEGER DEFAULT 0");
    ensure_column(conn, "students", "height_cm", "REAL DEFAULT 0");
    ensure_column(conn, "students", "base_weight_kg", "REAL DEFAULT 0");
    ensure_column(conn, "students", "include_holidays", "INTEGER NOT NULL DEFAULT 0");
    ensure_column(conn, "workout_logs", "plan_id", "INTEGER");
    ensure_column(conn, "workout_logs", "plan_day_id", "INTEGER");
    ensure_column(conn, "workout_logs", "notes", "TEXT DEFAULT ''");

    let _ = conn.execute_batch(
        "
        UPDATE students SET
            age = COALESCE((SELECT age FROM body_metrics b WHERE b.student_code = students.code ORDER BY recorded_date DESC, id DESC LIMIT 1), age),
            height_cm = COALESCE((SELECT height_cm FROM body_metrics b WHERE b.student_code = students.code ORDER BY recorded_date DESC, id DESC LIMIT 1), height_cm),
            base_weight_kg = COALESCE((SELECT weight_kg FROM body_metrics b WHERE b.student_code = students.code ORDER BY recorded_date DESC, id DESC LIMIT 1), base_weight_kg)
        WHERE age = 0 AND height_cm = 0 AND base_weight_kg = 0;
        ",
    );

    let _ = conn.execute_batch(
        "
        DELETE FROM sessions WHERE attendance != 'لغو' AND id NOT IN (
            SELECT MIN(id) FROM sessions WHERE attendance != 'لغو' GROUP BY date_iso, time_slot, shift
        );
        DELETE FROM sessions WHERE attendance != 'لغو' AND id NOT IN (
            SELECT MIN(id) FROM sessions WHERE attendance != 'لغو' GROUP BY student_code, date_iso, time_slot
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
            ON sessions(date_iso, time_slot, shift) WHERE attendance != 'لغو';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_student_slot
            ON sessions(student_code, date_iso, time_slot) WHERE attendance != 'لغو';
        CREATE INDEX IF NOT EXISTS idx_sessions_student_cycle ON sessions(student_code, cycle_num, date_iso);
        CREATE INDEX IF NOT EXISTS idx_sessions_date_slot ON sessions(date_iso, time_slot);
        CREATE INDEX IF NOT EXISTS idx_workouts_student_ex ON workout_logs(student_code, exercise, log_date);
        CREATE INDEX IF NOT EXISTS idx_metrics_student_date ON body_metrics(student_code, recorded_date);
        CREATE INDEX IF NOT EXISTS idx_audit_id ON audit_log(id DESC);
        ",
    );

    let user_cnt: i64 = conn
        .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))
        .unwrap_or(0);
    if user_cnt == 0 {
        let today = today_jalali_str();
        let admin_hash = hash_pin("1234");
        let _ = conn.execute(
            "INSERT INTO users (username, display_name, password_hash, is_superadmin, is_active, male_access, female_access, can_manage_students, can_manage_schedule, can_manage_body, can_manage_workouts, can_export_reports, can_manage_holidays, can_manage_system, created_at)
             VALUES ('admin', 'مدیریت و مربی اصلی', ?1, 1, 1, 'full', 'full', 1, 1, 1, 1, 1, 1, 1, ?2)",
            params![admin_hash, today],
        );
    }

    let seeded: bool = conn
        .query_row("SELECT COUNT(*) FROM settings WHERE key='holidays_seeded_v6'", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        > 0;
    if !seeded {
        seed_holidays(conn);
        let _ = conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('holidays_seeded_v6', '1')",
            [],
        );
    }

    init_finance_tables(conn)?;
    Ok(())
}

// ---------------- موتور زمان‌بندی و تداخل (داینامیک) ----------------
pub fn check_slot_compatibility(
    conn: &Connection,
    date_iso: &str,
    time_slot: &str,
    _incoming_type: &str,
    shift_pref: &str,
    exclude_student: Option<&str>,
    exclude_ids: &HashSet<i64>,
) -> std::result::Result<i32, String> {
    let max_cap = load_studio_config(conn).max_capacity.clamp(1, 20);

    let mut stmt = conn
        .prepare(
            "SELECT s.id, s.shift, s.student_code, st.program_type
             FROM sessions s JOIN students st ON st.code = s.student_code
             WHERE s.date_iso = ?1 AND s.time_slot = ?2 AND s.attendance != 'لغو'",
        )
        .map_err(|e| e.to_string())?;
    let sess_rows: Vec<(i32, String, String)> = stmt
        .query_map(params![date_iso, time_slot], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i32>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .filter(|(id, _, _, _)| !exclude_ids.contains(id))
        .map(|(_, sh, code, pt)| (sh, code, pt))
        .collect();

    let mut estmt = conn
        .prepare("SELECT shift FROM edu_bookings WHERE date_iso = ?1 AND time_slot = ?2")
        .map_err(|e| e.to_string())?;
    let edu_shifts: Vec<i32> = estmt
        .query_map(params![date_iso, time_slot], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    if let Some(ex_st) = exclude_student {
        if sess_rows.iter().any(|(_, code, _)| code == ex_st) {
            return Err("خود شاگرد در این ساعت جلسه دارد.".into());
        }
    }

    let mut taken: HashSet<i32> = sess_rows.iter().map(|(sh, _, _)| *sh).collect();
    for sh in &edu_shifts {
        taken.insert(*sh);
    }
    if (taken.len() as i32) >= max_cap {
        return Err(format!("ظرفیت این ساعت ({} نفر) تکمیل است.", max_cap));
    }

    if let Ok(pref_num) = shift_pref.trim().parse::<i32>() {
        if pref_num >= 1 && pref_num <= max_cap {
            return if !taken.contains(&pref_num) {
                Ok(pref_num)
            } else {
                Err("شیفت انتخاب‌شده پر است.".into())
            };
        }
    }

    for sh in 1..=max_cap {
        if !taken.contains(&sh) {
            return Ok(sh);
        }
    }
    Err("ظرفیت این ساعت تکمیل است.".into())
}

pub fn compute_schedule_plan(
    conn: &Connection,
    student_code: Option<&str>,
    program_type: &str,
    total_sessions: i32,
    start_date: NaiveDate,
    time_slot: &str,
    pattern: &str,
    custom_days: &str,
    shift_pref: &str,
    include_holidays: bool,
    exclude_ids: &HashSet<i64>,
) -> std::result::Result<SchedulePreview, String> {
    let mut hstmt = conn
        .prepare("SELECT date_iso, title FROM holidays")
        .map_err(|e| e.to_string())?;
    let hol_map: HashMap<String, String> = hstmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|x| x.ok())
        .collect();

    let allowed = allowed_weekdays(pattern, custom_days);
    let mut cur = start_date;
    let mut planned = Vec::new();
    let mut skipped_holidays = Vec::new();
    let mut conflicts = Vec::new();
    let mut attempts = 0;

    while (planned.len() as i32) < total_sessions && attempts < 365 {
        attempts += 1;
        let wd = persian_weekday(cur);
        let d_iso = cur.format("%Y-%m-%d").to_string();
        let d_sh = date_to_jalali_str(cur);
        if allowed.contains(&wd) {
            if !include_holidays && hol_map.contains_key(&d_iso) {
                let title = &hol_map[&d_iso];
                skipped_holidays.push(SkippedHoliday {
                    date_shamsi: d_sh,
                    title: title.clone(),
                });
            } else {
                match check_slot_compatibility(
                    conn,
                    &d_iso,
                    time_slot,
                    program_type,
                    shift_pref,
                    student_code,
                    exclude_ids,
                ) {
                    Ok(free_shift) => {
                        planned.push(PlannedSession {
                            session_num: (planned.len() as i32) + 1,
                            date_iso: d_iso,
                            date_shamsi: d_sh,
                            weekday: WEEKDAYS_FA[wd].to_string(),
                            time_slot: time_slot.to_string(),
                            shift: free_shift,
                        });
                    }
                    Err(reason) => {
                        conflicts.push(ScheduleConflict {
                            date_shamsi: d_sh,
                            reason,
                        });
                    }
                }
            }
        }
        cur += Duration::days(1);
    }

    Ok(SchedulePreview {
        planned,
        skipped_holidays,
        conflicts,
    })
}

pub fn next_student_code(conn: &Connection) -> String {
    let mut stmt = conn.prepare("SELECT code FROM students").unwrap();
    let mut mx = 0;
    if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
        for r in rows.flatten() {
            if let Some(num_str) = r.strip_prefix("GYM-") {
                if let Ok(n) = num_str.parse::<i32>() {
                    if n > mx {
                        mx = n;
                    }
                }
            }
        }
    }
    format!("GYM-{:04}", mx + 1)
}

pub fn cell_to_str(cell: Option<&Data>) -> String {
    match cell {
        None | Some(Data::Empty) => String::new(),
        Some(Data::Int(i)) => i.to_string(),
        Some(Data::Float(f)) => {
            if f.fract() == 0.0 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Some(Data::String(s)) => s.trim().to_string(),
        Some(v) => v.to_string().trim().to_string(),
    }
}

// ---------------- سیستم ضدتقلب تاریخ و ساعت ----------------
fn sign_clock_hwm(ts: i64) -> String {
    let mut mac = [0u8; 32];
    let payload = format!("gym_studio_hwm_v1:{}", ts);
    pbkdf2_hmac::<Sha256>(
        payload.as_bytes(),
        b"GYM_STUDIO_CLOCK_SEAL_9841",
        1_000,
        &mut mac,
    );
    format!("{}${}", ts, hex::encode(mac))
}

fn parse_and_verify_hwm(stored: &str) -> Option<i64> {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 2 {
        return None;
    }
    let ts: i64 = parts[0].parse().ok()?;
    let expected = sign_clock_hwm(ts);
    if ct_eq(stored.as_bytes(), expected.as_bytes()) {
        Some(ts)
    } else {
        None
    }
}

pub fn fetch_ntp_unix_secs() -> Option<i64> {
    use std::net::UdpSocket;
    use std::time::Duration as StdDuration;

    let servers = [
        "time.cloudflare.com:123",
        "pool.ntp.org:123",
        "time.google.com:123",
    ];
    let mut packet = [0u8; 48];
    packet[0] = 0x1B;

    for srv in servers {
        if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
            let _ = sock.set_read_timeout(Some(StdDuration::from_millis(1800)));
            let _ = sock.set_write_timeout(Some(StdDuration::from_millis(1800)));
            if sock.send_to(&packet, srv).is_ok() {
                let mut resp = [0u8; 48];
                if let Ok((len, _)) = sock.recv_from(&mut resp) {
                    if len >= 44 {
                        let secs_1900 =
                            u32::from_be_bytes([resp[40], resp[41], resp[42], resp[43]]) as i64;
                        let unix_secs = secs_1900 - 2_208_988_800;
                        if unix_secs > 1_700_000_000 {
                            return Some(unix_secs);
                        }
                    }
                }
            }
        }
    }
    None
}

pub fn verify_and_update_clock(conn: &Connection) -> crate::models::ClockStatus {
    use std::time::{SystemTime, UNIX_EPOCH};

    let today_shamsi = today_jalali_str();
    let local_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let stored_hwm: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key='clock_hwm'", [], |r| {
            r.get(0)
        })
        .ok();

    let mut prev_hwm: Option<i64> = None;
    if let Some(raw) = stored_hwm {
        match parse_and_verify_hwm(&raw) {
            Some(ts) => prev_hwm = Some(ts),
            None => {
                return crate::models::ClockStatus {
                    ok: false,
                    source: "offline".into(),
                    drift_minutes: 0,
                    today_shamsi,
                    message: "مهر زمانی دیتابیس دستکاری شده است. لطفاً تاریخ سیستم را بررسی و به اینترنت متصل شوید.".into(),
                };
            }
        }
    }

    if let Some(ntp_ts) = fetch_ntp_unix_secs() {
        let diff_secs = (local_ts - ntp_ts).abs();
        let diff_mins = diff_secs / 60;
        if diff_secs > 600 {
            return crate::models::ClockStatus {
                ok: false,
                source: "online".into(),
                drift_minutes: diff_mins,
                today_shamsi,
                message: format!(
                    "تاریخ یا ساعت ویندوز حدود {} دقیقه با زمان واقعی اینترنت اختلاف دارد. لطفاً ساعت سیستم را تنظیم کنید.",
                    diff_mins
                ),
            };
        }
        let new_hwm = prev_hwm.map_or(ntp_ts, |p| p.max(ntp_ts));
        let _ = conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('clock_hwm', ?1)",
            params![sign_clock_hwm(new_hwm)],
        );
        return crate::models::ClockStatus {
            ok: true,
            source: "online".into(),
            drift_minutes: diff_mins,
            today_shamsi,
            message: "زمان سیستم با سرور آنلاین تأیید شد.".into(),
        };
    }

    if let Some(hwm_ts) = prev_hwm {
        if local_ts + 300 < hwm_ts {
            let back_mins = (hwm_ts - local_ts) / 60;
            return crate::models::ClockStatus {
                ok: false,
                source: "offline".into(),
                drift_minutes: back_mins,
                today_shamsi,
                message: format!(
                    "ساعت یا تاریخ ویندوز حدود {} دقیقه به عقب کشیده شده است. تا اصلاح تاریخ سیستم، امکان ثبت مطمئن وجود ندارد.",
                    back_mins
                ),
            };
        }
    }

    let new_hwm = prev_hwm.map_or(local_ts, |p| p.max(local_ts));
    let _ = conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('clock_hwm', ?1)",
        params![sign_clock_hwm(new_hwm)],
    );

    crate::models::ClockStatus {
        ok: true,
        source: "offline".into(),
        drift_minutes: 0,
        today_shamsi,
        message: "زمان سیستم در حالت آفلاین معتبر است.".into(),
    }
}

// ---------------- جداول ماژول مالی و تنظیمات استودیو ----------------
pub fn init_finance_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS tuition_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_code TEXT NOT NULL,
            cycle_num INTEGER NOT NULL DEFAULT 1,
            total_amount INTEGER NOT NULL DEFAULT 0,
            discount_amount INTEGER NOT NULL DEFAULT 0,
            paid_amount INTEGER NOT NULL DEFAULT 0,
            payment_method TEXT NOT NULL DEFAULT 'کارت‌خوان',
            paid_date TEXT NOT NULL,
            due_date TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            FOREIGN KEY (student_code) REFERENCES students(code) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_tuition_student ON tuition_payments(student_code);
        CREATE INDEX IF NOT EXISTS idx_tuition_date ON tuition_payments(paid_date);

        CREATE TABLE IF NOT EXISTS gym_expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'عمومی',
            amount INTEGER NOT NULL DEFAULT 0,
            expense_date TEXT NOT NULL,
            payment_method TEXT NOT NULL DEFAULT 'کارت‌به‌کارت',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_expense_date ON gym_expenses(expense_date);",
    )?;
    Ok(())
}

pub fn load_module_settings(conn: &Connection) -> crate::models::ModuleSettings {
    let get_bool = |k: &str, def: bool| -> bool {
        conn.query_row("SELECT value FROM settings WHERE key=?1", [k], |r| {
            r.get::<_, String>(0)
        })
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(def)
    };
    crate::models::ModuleSettings {
        enable_finance: get_bool("mod_finance", false),
        enable_expenses: get_bool("mod_expenses", false),
    }
}

pub fn save_module_settings(
    conn: &Connection,
    cfg: &crate::models::ModuleSettings,
) -> Result<()> {
    let f_val = if cfg.enable_finance { "1" } else { "0" };
    let e_val = if cfg.enable_finance && cfg.enable_expenses {
        "1"
    } else {
        "0"
    };
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('mod_finance', ?1)",
        params![f_val],
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('mod_expenses', ?1)",
        params![e_val],
    )?;
    Ok(())
}

pub fn load_studio_config(conn: &Connection) -> crate::models::StudioConfig {
    let get_str = |k: &str| -> Option<String> {
        conn.query_row("SELECT value FROM settings WHERE key=?1", [k], |r| r.get(0)).ok()
    };
    let get_bool = |k: &str, def: bool| -> bool {
        get_str(k)
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(def)
    };

    let slots: Vec<String> = get_str("studio_slots")
        .and_then(|s| serde_json::from_str(&s).ok())
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| SLOTS.iter().map(|s| s.to_string()).collect());

    let max_capacity: i32 = get_str("studio_max_cap")
        .and_then(|s| s.parse().ok())
        .unwrap_or(2)
        .clamp(1, 20);

    let program_types: Vec<String> = get_str("studio_programs")
        .and_then(|s| serde_json::from_str(&s).ok())
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| vec!["خصوصی".into(), "نیمه‌خصوصی".into(), "عمومی".into()]);

    crate::models::StudioConfig {
        slots,
        max_capacity,
        program_types,
        enable_calendar: get_bool("mod_calendar", true),
        enable_workouts: get_bool("mod_workouts", true),
        enable_body: get_bool("mod_body", true),
        enable_finance: get_bool("mod_finance", false),
        enable_expenses: get_bool("mod_expenses", false),
    }
}

pub fn save_studio_config(conn: &Connection, cfg: &crate::models::StudioConfig) -> Result<()> {
    let slots_json = serde_json::to_string(&cfg.slots).unwrap_or_else(|_| "[]".into());
    let progs_json = serde_json::to_string(&cfg.program_types).unwrap_or_else(|_| "[]".into());
    let b = |v: bool| if v { "1" } else { "0" };

    let pairs = [
        ("studio_slots", slots_json),
        ("studio_max_cap", cfg.max_capacity.clamp(1, 20).to_string()),
        ("studio_programs", progs_json),
        ("mod_calendar", b(cfg.enable_calendar).to_string()),
        ("mod_workouts", b(cfg.enable_workouts).to_string()),
        ("mod_body", b(cfg.enable_body).to_string()),
        ("mod_finance", b(cfg.enable_finance).to_string()),
        ("mod_expenses", b(cfg.enable_finance && cfg.enable_expenses).to_string()),
    ];
    for (k, v) in pairs {
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            params![k, v],
        )?;
    }
    Ok(())
}