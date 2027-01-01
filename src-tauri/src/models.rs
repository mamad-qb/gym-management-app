#![allow(non_snake_case)]

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize, Deserialize, Clone)]
pub struct UserSession {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub is_superadmin: bool,
    pub male_access: String,   // "none" | "basic" | "full"
    pub female_access: String, // "none" | "basic" | "full"
    pub can_manage_students: bool,
    pub can_manage_schedule: bool,
    pub can_manage_body: bool,
    pub can_manage_workouts: bool,
    pub can_export_reports: bool,
    pub can_manage_holidays: bool,
    pub can_manage_system: bool,
}

impl UserSession {
    pub fn access_for_gender(&self, gender: &str) -> &str {
        if self.is_superadmin {
            return "full";
        }
        if gender == "female" {
            self.female_access.as_str()
        } else {
            self.male_access.as_str()
        }
    }

    pub fn can_see_gender(&self, gender: &str) -> bool {
        self.access_for_gender(gender) != "none"
    }

    pub fn has_full_gender(&self, gender: &str) -> bool {
        self.access_for_gender(gender) == "full"
    }
}

#[derive(Serialize, Deserialize)]
pub struct LoginUserOption {
    pub username: String,
    pub display_name: String,
    pub role_label: String,
}

#[derive(Serialize, Deserialize)]
pub struct UserDto {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub is_superadmin: bool,
    pub is_active: bool,
    pub male_access: String,
    pub female_access: String,
    pub can_manage_students: bool,
    pub can_manage_schedule: bool,
    pub can_manage_body: bool,
    pub can_manage_workouts: bool,
    pub can_export_reports: bool,
    pub can_manage_holidays: bool,
    pub can_manage_system: bool,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct UserInput {
    pub id: Option<i64>,
    pub username: String,
    pub displayName: String,
    pub password: Option<String>,
    pub isActive: bool,
    pub maleAccess: String,
    pub femaleAccess: String,
    pub canManageStudents: bool,
    pub canManageSchedule: bool,
    pub canManageBody: bool,
    pub canManageWorkouts: bool,
    pub canExportReports: bool,
    pub canManageHolidays: bool,
    pub canManageSystem: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct StudentDto {
    pub code: String,
    pub first_name: String,
    pub last_name: String,
    pub gender: String,
    pub phone: String,
    pub age: i32,
    pub height_cm: f64,
    pub base_weight_kg: f64,
    pub medical_notes: String,
    pub program_type: String,
    pub pattern: String,
    pub custom_days: String,
    pub include_holidays: bool,
    pub default_time: String,
    pub current_cycle: i32,
    pub cycle_sessions: i32,
    pub status: String,
    pub archived_at: String,
    pub remaining: i64,
    pub passed: i64,
    pub attended_sessions: i64,
    pub access_level: String, // "basic" | "full"
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CalendarItem {
    pub kind: String, // "session" | "edu" | "blocked"
    pub id: i64,
    pub title: String,
    pub student_code: String,
    pub program_type: String,
    pub attendance: String,
    pub phone: String,
    pub notes: String,
    pub is_past: bool,
}

#[derive(Serialize, Deserialize)]
pub struct CalendarDay {
    pub date_iso: String,
    pub date_shamsi: String,
    pub weekday: String,
    pub is_today: bool,
    pub is_past: bool,
    pub holiday: String,
}

#[derive(Serialize, Deserialize)]
pub struct CalendarWeekResponse {
    pub offset: i32,
    pub week_range: String,
    pub days: Vec<CalendarDay>,
    pub slots: Vec<String>,
    pub max_capacity: i32,
    pub grid: HashMap<String, HashMap<String, HashMap<String, Option<CalendarItem>>>>,
}

#[derive(Serialize, Deserialize)]
pub struct RenewalItem {
    pub code: String,
    pub full_name: String,
    pub phone: String,
    pub last_session: String,
    pub remaining: i64,
    pub cycle: i32,
}

#[derive(Serialize, Deserialize)]
pub struct DashboardResponse {
    pub today_shamsi: String,
    pub today_weekday: String,
    pub week_range: String,
    pub active_students: usize,
    pub week_total: i64,
    pub week_edu: i64,
    pub today_sessions: Vec<CalendarItem>,
    pub today_edu: Vec<CalendarItem>,
    pub renewals_week: Vec<RenewalItem>,
    pub overdue_renewals: Vec<RenewalItem>,
    pub last_two: Vec<RenewalItem>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PlannedSession {
    pub session_num: i32,
    pub date_iso: String,
    pub date_shamsi: String,
    pub weekday: String,
    pub time_slot: String,
    pub shift: i32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SkippedHoliday {
    pub date_shamsi: String,
    pub title: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ScheduleConflict {
    pub date_shamsi: String,
    pub reason: String,
}

#[derive(Serialize, Deserialize)]
pub struct SchedulePreview {
    pub planned: Vec<PlannedSession>,
    pub skipped_holidays: Vec<SkippedHoliday>,
    pub conflicts: Vec<ScheduleConflict>,
}

#[derive(Serialize, Deserialize)]
pub struct SessionDto {
    pub id: i64,
    pub cycle_num: i32,
    pub session_num: i32,
    pub date_iso: String,
    pub date_shamsi: String,
    pub weekday: String,
    pub time_slot: String,
    pub shift: i32,
    pub attendance: String,
    pub is_past: bool,
}

#[derive(Serialize, Deserialize)]
pub struct FreezeLogDto {
    pub id: i64,
    pub start_date_shamsi: String,
    pub end_date_shamsi: String,
    pub freeze_days: i32,
    pub shifted_sessions: i32,
    pub reason: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct StudentScheduleResponse {
    pub sessions: Vec<SessionDto>,
    pub freezes: Vec<FreezeLogDto>,
}

#[derive(Serialize, Deserialize)]
pub struct FreezeChange {
    pub session_id: i64,
    pub old_date_shamsi: String,
    pub new_date_shamsi: String,
    pub new_weekday: String,
    pub time_slot: String,
    pub shift: i32,
}

#[derive(Serialize, Deserialize)]
pub struct FreezePreview {
    pub affected_count: usize,
    pub resume_date_shamsi: String,
    pub changes: Vec<FreezeChange>,
    pub skipped_holidays: Vec<SkippedHoliday>,
    pub conflicts: Vec<ScheduleConflict>,
}

#[derive(Serialize, Deserialize)]
pub struct HolidayDto {
    pub date_iso: String,
    pub date_shamsi: String,
    pub title: String,
    pub sessions_count: i64,
}

#[derive(Serialize, Deserialize)]
pub struct WorkoutLog {
    pub id: i64,
    pub student_code: String,
    pub log_date: String,
    pub exercise: String,
    pub sets: i32,
    pub reps: i32,
    pub weight: f64,
    pub rir_tag: String,
    pub notes: String,
}

#[derive(Serialize, Deserialize)]
pub struct LastExerciseLog {
    pub log_date: String,
    pub sets: i32,
    pub reps: i32,
    pub weight: f64,
    pub rir_tag: String,
}

#[derive(Serialize, Deserialize)]
pub struct PlanExerciseDto {
    pub id: i64,
    pub ex_order: i32,
    pub exercise_name: String,
    pub target_sets: i32,
    pub target_reps: String,
    pub notes: String,
    pub last_log: Option<LastExerciseLog>,
}

#[derive(Serialize, Deserialize)]
pub struct PlanDayDto {
    pub id: i64,
    pub day_order: i32,
    pub title: String,
    pub exercises: Vec<PlanExerciseDto>,
}

#[derive(Serialize, Deserialize)]
pub struct WorkoutPlanDto {
    pub id: i64,
    pub title: String,
    pub is_active: bool,
    pub notes: String,
    pub created_at: String,
    pub days: Vec<PlanDayDto>,
}

#[derive(Serialize, Deserialize)]
pub struct PlanExerciseInput {
    pub exerciseName: String,
    pub targetSets: i32,
    pub targetReps: String,
    pub notes: String,
}

#[derive(Serialize, Deserialize)]
pub struct PlanDayInput {
    pub title: String,
    pub exercises: Vec<PlanExerciseInput>,
}

#[derive(Serialize, Deserialize)]
pub struct WorkoutEntryInput {
    pub exercise: String,
    pub sets: i32,
    pub reps: i32,
    pub weight: f64,
    pub rirTag: String,
    pub notes: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct BodyMetric {
    pub id: i64,
    pub student_code: String,
    pub recorded_date: String,
    pub height_cm: f64,
    pub weight_kg: f64,
    pub age: i32,
    pub visceral_fat: f64,
    pub waist_cm: f64,
    pub smm_kg: f64,
    pub pbf_percent: f64,
}

#[derive(Serialize, Deserialize)]
pub struct BackupInfo {
    pub filename: String,
    pub size_kb: u64,
    pub backup_dir: String,
}

#[derive(Serialize, Deserialize)]
pub struct AuditLogDto {
    pub id: i64,
    pub actor_name: String,
    pub action: String,
    pub target: String,
    pub details: String,
    pub created_at: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct ClockStatus {
    pub ok: bool,
    pub source: String, // "online" یا "offline"
    pub drift_minutes: i64,
    pub today_shamsi: String,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MgmtStudentRow {
    pub code: String,
    pub full_name: String,
    pub gender: String,
    pub program_type: String,
    pub pattern: String,
    pub default_time: String,
    pub current_cycle: i32,
    pub cycle_sessions: i32,
    pub attended_in_cycle: i32,
    pub remaining: i32,
    pub last_session_shamsi: String,
    pub status_tag: String, // "عقب‌افتاده" | "تمدید این هفته" | "۲ جلسه آخر" | "فعال"
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MgmtSlotCell {
    pub used: i32,
    pub free: i32,
    pub labels: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MgmtCapacityDay {
    pub date_iso: String,
    pub date_shamsi: String,
    pub weekday: String,
    pub holiday: Option<String>,
    pub slots: std::collections::HashMap<String, MgmtSlotCell>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct MgmtReportData {
    pub generated_at_shamsi: String,
    pub week_range: String,
    pub total_active: i32,
    pub male_count: i32,
    pub female_count: i32,
    pub private_count: i32,
    pub public_count: i32,
    pub week_sessions_count: i32,
    pub week_edu_count: i32,
    pub total_capacity_slots: i32,
    pub used_capacity_slots: i32,
    pub occupancy_percent: i32,
    pub overdue_count: i32,
    pub renewing_week_count: i32,
    pub last_two_count: i32,
    pub slots: Vec<String>,
    pub max_capacity: i32,
    pub days: Vec<MgmtCapacityDay>,
    pub students: Vec<MgmtStudentRow>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct ModuleSettings {
    pub enable_finance: bool,
    pub enable_expenses: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TuitionRecordDto {
    pub id: i64,
    pub student_code: String,
    pub student_name: String,
    pub cycle_num: i32,
    pub total_amount: i64,
    pub discount_amount: i64,
    pub paid_amount: i64,
    pub remaining_amount: i64,
    pub payment_method: String,
    pub paid_date: String,
    pub due_date: String,
    pub notes: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct GymExpenseDto {
    pub id: i64,
    pub title: String,
    pub category: String,
    pub amount: i64,
    pub expense_date: String,
    pub payment_method: String,
    pub notes: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct FinanceSummaryDto {
    pub total_income: i64,
    pub total_debt: i64,
    pub total_expenses: i64,
    pub net_profit: i64,
    pub pos_total: i64,
    pub card_transfer_total: i64,
    pub cash_total: i64,
    pub debtors_count: i32,
    pub payments: Vec<TuitionRecordDto>,
    pub debtors: Vec<TuitionRecordDto>,
    pub expenses: Vec<GymExpenseDto>,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct StudioConfig {
    pub slots: Vec<String>,
    pub max_capacity: i32,
    pub program_types: Vec<String>,
    pub enable_calendar: bool,
    pub enable_workouts: bool,
    pub enable_body: bool,
    pub enable_finance: bool,
    pub enable_expenses: bool,
}