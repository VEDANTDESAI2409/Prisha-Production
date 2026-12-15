export interface MongoDocument {
  _id: string;
}
export type AdminRole = 'OWNER_ADMIN';
export type PaymentType = 'DAILY_WAGE' | 'FIXED_PER_ORDER' | 'CUSTOM';
export type OrderStatus = 'NEW' | 'CONFIRMED' | 'MATERIAL_PENDING' | 'ASSIGNED' | 'IN_PROGRESS' | 'READY' | 'COMPLETED' | 'DELIVERED' | 'CANCELLED';
export type OrderType = 'YOUTUBE_LIVE' | 'PRODUCT' | 'SERVICE' | 'EVENT_PRODUCTION' | 'CUSTOM';
export type OrderSource = 'YOUTUBE_LIVE' | 'WHATSAPP' | 'PHONE_CALL' | 'DIRECT' | 'INSTAGRAM' | 'OTHER';
export type OrderPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type WorkStatus = 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED';
export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE';
export type MaterialMovementType = 'STOCK_IN' | 'ISSUED' | 'CONSUMED' | 'RETURNED_UNUSED' | 'DAMAGED' | 'LOST';
export type EquipmentTrackingMode = 'INDIVIDUAL' | 'QUANTITY' | 'HYBRID';
export type EquipmentStatus = 'GOOD' | 'NEEDS_MAINTENANCE' | 'IN_REPAIR' | 'RETIRED';
export type EquipmentMovementType = 'ISSUE' | 'RETURN' | 'MARK_DAMAGED' | 'MARK_LOST' | 'MAINTENANCE_OUT' | 'MAINTENANCE_IN' | 'ADD_STOCK';
export type CalendarEventType = 'CUSTOM_SCHEDULE' | 'SITE_VISIT' | 'MEETING' | 'MAINTENANCE' | 'REMINDER';

export interface AdminDocument extends MongoDocument {
  name: string;
  username: string;
  email: string;
  password_hash: string;
  recovery_key_hash: string;
  reset_token_hash: string | null;
  reset_token_expires_at: string | null;
  role: AdminRole;
  is_active: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminSessionDocument extends MongoDocument {
  admin_id: string;
  token_hash: string;
  user_agent: string | null;
  ip_address: string | null;
  device_label: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  last_seen_at: string;
}

export interface BusinessSettingsDocument extends MongoDocument {
  business_name: string;
  tagline: string;
  logo_data_url: string | null;
  timezone: string;
  currency_code: string;
  default_daily_wage_paise: number;
  half_day_multiplier_bps: number;
  order_categories_json: string;
  product_categories_json: string;
  service_categories_json: string;
  material_categories_json: string;
  expense_categories_json: string;
  payment_methods_json: string;
  units_json: string;
  notification_prefs_json: string;
  updated_at: string;
}

export interface CustomerDocument extends MongoDocument {
  customer_code: string;
  full_name: string;
  primary_mobile: string;
  alternate_mobile: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  is_active: number;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export interface KarigarDocument extends MongoDocument {
  karigar_code: string;
  full_name: string;
  mobile: string;
  address: string | null;
  skills_json: string;
  work_category: string | null;
  joining_date: string;
  payment_type: PaymentType;
  default_rate_paise: number;
  is_active: number;
  notes: string | null;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export interface OrderDocument extends MongoDocument {
  order_code: string;
  customer_id: string;
  customer_name_snapshot: string;
  customer_mobile_snapshot: string;
  order_type: OrderType;
  order_category: string | null;
  order_source: OrderSource;
  order_date: string;
  due_date: string;
  priority: OrderPriority;
  status: OrderStatus;
  title: string;
  description: string | null;
  agreed_total_paise: number;
  estimated_cost_paise: number;
  special_instructions: string | null;
  internal_notes: string | null;
  cancel_reason: string | null;
  cancelled_at: string | null;
  yt_live_session_name: string | null;
  yt_live_session_date: string | null;
  yt_live_order_ref: string | null;
  yt_product_variant: string | null;
  yt_customer_confirmed: number;
  yt_dispatch_details: string | null;
  event_name: string | null;
  event_date: string | null;
  event_venue: string | null;
  event_type: string | null;
  setup_requirements: string | null;
  sound_requirements: string | null;
  lighting_requirements: string | null;
  stage_decor_requirements: string | null;
  crew_requirements: string | null;
  equipment_requirements: string | null;
  is_demo: number;
  is_deleted: number;
  created_at: string;
  updated_at: string;
}

export interface OrderItemDocument extends MongoDocument {
  order_id: string;
  item_name: string;
  description: string | null;
  variant: string | null;
  quantity: number;
  unit: string;
  unit_price_paise: number;
  line_total_paise: number;
  sort_order: number;
  created_at: string;
}

export interface OrderStatusHistoryDocument extends MongoDocument {
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  note: string | null;
  changed_by_admin_id: string | null;
  created_at: string;
}

export interface OrderAttachmentDocument extends MongoDocument {
  order_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  gridfs_file_id?: string | null;
  sha256?: string | null;
  note: string | null;
  uploaded_by_admin_id: string | null;
  created_at: string;
}

export interface ActivityLogDocument extends MongoDocument {
  admin_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  metadata_json: string | null;
  ip_address: string | null;
  created_at: string;
}

export interface CodeCounterDocument extends MongoDocument {
  next_seq: number;
}

export interface KarigarAssignmentDocument extends MongoDocument {
  order_id: string;
  karigar_id: string;
  assigned_date: string;
  expected_completion_date: string | null;
  work_description: string;
  payment_type: PaymentType;
  agreed_rate_paise: number;
  work_status: WorkStatus;
  completed_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DailyTaskNote {
  date: string;
  note: string;
}

export interface WorkTaskDocument extends MongoDocument {
  order_id: string;
  karigar_id: string | null;
  assignment_id: string | null;
  title: string;
  description: string | null;
  start_date: string;
  expected_completion_date: string;
  completed_date: string | null;
  progress_percent: number;
  status: TaskStatus;
  daily_notes_json: string;
  created_at: string;
  updated_at: string;
}

export interface AttendanceDocument extends MongoDocument {
  karigar_id: string;
  attendance_date: string;
  status: AttendanceStatus;
  order_id: string | null;
  daily_rate_snapshot_paise: number;
  earned_paise: number;
  notes: string | null;
  marked_by_admin_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface MaterialDocument extends MongoDocument {
  material_code: string;
  name: string;
  category: string;
  unit: string;
  available_qty: number;
  issued_qty: number;
  min_stock_level: number;
  cost_per_unit_paise: number;
  notes: string | null;
  is_active: number;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export interface MaterialMovementDocument extends MongoDocument {
  material_id: string;
  order_id: string | null;
  movement_type: MaterialMovementType;
  source_pool: 'AVAILABLE' | 'ISSUED' | null;
  quantity: number;
  unit_cost_paise: number;
  total_cost_paise: number;
  movement_date: string;
  person_name: string;
  notes: string | null;
  created_by_admin_id: string | null;
  created_at: string;
}

export interface EquipmentCategoryDocument extends MongoDocument {
  name: string;
  tracking_mode: EquipmentTrackingMode;
  description: string | null;
  created_at: string;
}

export interface EquipmentDocument extends MongoDocument {
  equipment_code: string;
  name: string;
  category_id: string;
  tracking_mode: EquipmentTrackingMode;
  serial_number: string | null;
  total_qty: number;
  available_qty: number;
  issued_qty: number;
  damaged_qty: number;
  lost_qty: number;
  maintenance_status: EquipmentStatus;
  notes: string | null;
  is_active: number;
  is_demo: number;
  created_at: string;
  updated_at: string;
}

export interface EquipmentMovementDocument extends MongoDocument {
  equipment_id: string;
  order_id: string | null;
  movement_type: EquipmentMovementType;
  quantity: number;
  condition_on_return: 'GOOD' | 'MINOR_WEAR' | 'DAMAGED' | 'LOST' | null;
  person_name: string;
  movement_date: string;
  notes: string | null;
  created_by_admin_id: string | null;
  created_at: string;
}

export interface CalendarEventDocument extends MongoDocument {
  title: string;
  event_type: CalendarEventType;
  start_datetime: string;
  end_datetime: string;
  order_id: string | null;
  karigar_id: string | null;
  location: string | null;
  notes: string | null;
  created_by_admin_id: string | null;
  created_at: string;
  updated_at: string;
}

export type CustomerPaymentKind = 'ADVANCE' | 'PARTIAL' | 'FINAL' | 'REFUND';
export type KarigarPaymentKind = 'ADVANCE' | 'PARTIAL' | 'FULL' | 'ADJUSTMENT';
export type NotificationSeverity = 'INFO' | 'WARNING' | 'DANGER' | 'SUCCESS';
export type DeliveryStatus = 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED' | 'CANCELLED';

export interface ExpenseDocument extends MongoDocument {
  expense_code: string; title: string; category: string; amount_paise: number; expense_date: string;
  payment_method: string; paid_to: string; description: string | null; receipt_path: string | null;
  receipt_gridfs_file_id?: string | null;
  order_id: string | null; notes: string | null; is_deleted: number; is_demo: number;
  created_by_admin_id: string | null; created_at: string; updated_at: string;
}
export interface ExpenseAuditDocument extends MongoDocument {
  expense_id: string; previous_json: string; new_json: string; reason: string | null;
  changed_by_admin_id: string | null; created_at: string;
}
export interface CustomerPaymentDocument extends MongoDocument {
  payment_code: string; order_id: string; customer_id: string; payment_kind: CustomerPaymentKind;
  amount_paise: number; payment_date: string; payment_method: string; transaction_ref: string | null;
  idempotency_key: string | null; notes: string | null; is_reversed: number; reversed_reason: string | null;
  reversed_at: string | null; created_by_admin_id: string | null; created_at: string;
}
export interface KarigarPaymentDocument extends MongoDocument {
  payout_code: string; karigar_id: string; order_id: string | null; payment_kind: KarigarPaymentKind;
  amount_paise: number; payment_date: string; payment_method: string; reference_number: string | null;
  idempotency_key: string | null; notes: string | null; is_reversed: number; reversed_reason: string | null;
  reversed_at: string | null; created_by_admin_id: string | null; created_at: string;
}
export interface NotificationDocument extends MongoDocument {
  type: string; title: string; message: string; severity: NotificationSeverity; entity_type: string | null;
  entity_id: string | null; dedupe_key: string | null; is_read: number; read_at: string | null;
  delivery_channel: string; delivery_status: DeliveryStatus; retry_count: number; delivery_error: string | null;
  scheduled_for: string | null; delivered_at: string | null; created_at: string;
}
export interface FcmDeviceTokenDocument extends MongoDocument {
  admin_id: string; token: string; device_label: string | null; platform: string | null;
  created_at: string; last_used_at: string;
}
export interface NotificationOutboxDocument extends MongoDocument {
  delivery_id: string; notification_id: string; device_token_id: string; status: 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED' | 'CANCELLED';
  attempts: number; max_attempts: number; next_attempt_at: string; lease_owner: string | null; lease_until: string | null;
  provider_message_id: string | null; last_error: string | null; created_at: string; updated_at: string;
}
export interface ScheduledReminderDocument extends MongoDocument {
  reminder_key: string; type: string; title: string; message: string; severity: NotificationSeverity;
  entity_type: string | null; entity_id: string | null; scheduled_for: string; status: 'SCHEDULED' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED' | 'FAILED';
  push: boolean; attempts: number; max_attempts: number; lease_owner: string | null; lease_until: string | null;
  last_error: string | null; notification_id: string | null; created_at: string; updated_at: string;
}
