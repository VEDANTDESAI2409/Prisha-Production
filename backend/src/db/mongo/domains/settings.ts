import { z } from 'zod';
import type { ClientSession } from 'mongodb';
import type { BusinessSettingsDocument, EquipmentCategoryDocument } from './models';
import { defaultMongoDomainStore, MongoDomainError, runDomainTransaction, writeMongoActivity, type MongoDomainStore } from './common';
import { nowISO } from '../../../utils/dates';

export const BUSINESS_SETTINGS_ID = '1';

export const DEFAULT_BUSINESS_SETTINGS = {
  business_name: 'Prisha Production',
  tagline: 'One Business. One Account. Every Device.',
  logo_data_url: null,
  timezone: 'Asia/Kolkata',
  currency_code: 'INR',
  default_daily_wage_paise: 70000,
  half_day_multiplier_bps: 5000,
  order_categories_json: JSON.stringify(['YouTube Live Sale', 'Retail Product', 'Custom Fabrication', 'Audio & Sound Production', 'Lighting & Stage Setup', 'Event & Wedding Decor', 'Full Production Package', 'Repair & Maintenance']),
  product_categories_json: JSON.stringify(['Stage Props', 'Lighting Fixtures', 'Sound Gear', 'Decor Backdrop', 'Live Merchandise', 'Custom Craft']),
  service_categories_json: JSON.stringify(['Live Event Production', 'DJ & Sound Setup', 'Stage & Truss Rigging', 'LED Wall & Lighting', 'Custom Fabrication Work', 'Equipment Rental & Crew']),
  material_categories_json: JSON.stringify(['Electrical & Wiring', 'Lighting Consumables', 'Fabric & Drapes', 'Wood & Truss Hardware', 'Audio Cables & Connectors', 'Packaging & Dispatch', 'Paint & Finish', 'General Consumables']),
  expense_categories_json: JSON.stringify(['Material', 'Travel', 'Fuel', 'Food', 'Accommodation', 'Labour', 'Equipment', 'Maintenance', 'Other']),
  payment_methods_json: JSON.stringify(['Cash', 'UPI', 'Bank Transfer', 'Card', 'Cheque', 'Other']),
  units_json: JSON.stringify(['pcs', 'set', 'box', 'meter', 'feet', 'kg', 'liter', 'roll', 'day', 'hour', 'event', 'service']),
  notification_prefs_json: JSON.stringify({ reminderTwoDaysBefore: true, reminderOnDeadlineDay: true, overdueOrderAlerts: true, lowStockAlerts: true, pendingSalaryAlerts: true, pendingCustomerPaymentAlerts: true, upcomingEventAlerts: true, pushEnabled: false }),
} satisfies Omit<BusinessSettingsDocument, '_id' | 'updated_at'>;

const notificationPrefsSchema = z.object({
  reminderTwoDaysBefore: z.boolean(),
  reminderOnDeadlineDay: z.boolean(),
  overdueOrderAlerts: z.boolean(),
  lowStockAlerts: z.boolean(),
  pendingSalaryAlerts: z.boolean(),
  pendingCustomerPaymentAlerts: z.boolean(),
  upcomingEventAlerts: z.boolean(),
  pushEnabled: z.boolean().optional(),
});

export const businessSettingsSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  tagline: z.string().trim().min(2).max(200),
  logoDataUrl: z.string().max(2_000_000).optional().nullable(),
  timezone: z.string().trim().min(2).max(60).default('Asia/Kolkata'),
  currencyCode: z.string().trim().min(3).max(6).default('INR'),
  defaultDailyWagePaise: z.coerce.number().int().min(0),
  halfDayMultiplierBps: z.coerce.number().int().min(0).max(10000),
  orderCategories: z.array(z.string().trim().min(1)).min(1),
  productCategories: z.array(z.string().trim().min(1)).min(1),
  serviceCategories: z.array(z.string().trim().min(1)).min(1),
  materialCategories: z.array(z.string().trim().min(1)).min(1),
  expenseCategories: z.array(z.string().trim().min(1)).min(1),
  paymentMethods: z.array(z.string().trim().min(1)).min(1),
  units: z.array(z.string().trim().min(1)).min(1),
  notificationPrefs: notificationPrefsSchema,
});

export type BusinessSettingsInput = z.infer<typeof businessSettingsSchema>;

function parseStringArray(value: string): string[] {
  return z.array(z.string()).parse(JSON.parse(value));
}

function parseNotificationPrefs(value: string) {
  return notificationPrefsSchema.parse(JSON.parse(value));
}

function toApiSettings(row: BusinessSettingsDocument) {
  return {
    businessName: row.business_name,
    tagline: row.tagline,
    logoDataUrl: row.logo_data_url,
    timezone: row.timezone,
    currencyCode: row.currency_code,
    defaultDailyWagePaise: Number(row.default_daily_wage_paise),
    halfDayMultiplierBps: Number(row.half_day_multiplier_bps),
    orderCategories: parseStringArray(row.order_categories_json),
    productCategories: parseStringArray(row.product_categories_json),
    serviceCategories: parseStringArray(row.service_categories_json),
    materialCategories: parseStringArray(row.material_categories_json),
    expenseCategories: parseStringArray(row.expense_categories_json),
    paymentMethods: parseStringArray(row.payment_methods_json),
    units: parseStringArray(row.units_json),
    notificationPrefs: parseNotificationPrefs(row.notification_prefs_json),
    updatedAt: row.updated_at,
  };
}

function settingsDocument(body: BusinessSettingsInput, updatedAt: string): BusinessSettingsDocument {
  return {
    _id: BUSINESS_SETTINGS_ID,
    business_name: body.businessName,
    tagline: body.tagline,
    logo_data_url: body.logoDataUrl ?? null,
    timezone: body.timezone,
    currency_code: body.currencyCode,
    default_daily_wage_paise: body.defaultDailyWagePaise,
    half_day_multiplier_bps: body.halfDayMultiplierBps,
    order_categories_json: JSON.stringify(body.orderCategories),
    product_categories_json: JSON.stringify(body.productCategories),
    service_categories_json: JSON.stringify(body.serviceCategories),
    material_categories_json: JSON.stringify(body.materialCategories),
    expense_categories_json: JSON.stringify(body.expenseCategories),
    payment_methods_json: JSON.stringify(body.paymentMethods),
    units_json: JSON.stringify(body.units),
    notification_prefs_json: JSON.stringify(body.notificationPrefs),
    updated_at: updatedAt,
  };
}

export async function getBusinessSettings(store: MongoDomainStore = defaultMongoDomainStore) {
  const settings = await store.database().collection<BusinessSettingsDocument>('business_settings').findOne({ _id: BUSINESS_SETTINGS_ID });
  if (!settings) {
    return {
      businessName: DEFAULT_BUSINESS_SETTINGS.business_name,
      tagline: DEFAULT_BUSINESS_SETTINGS.tagline,
      logoDataUrl: null,
      timezone: DEFAULT_BUSINESS_SETTINGS.timezone,
      currencyCode: DEFAULT_BUSINESS_SETTINGS.currency_code,
      defaultDailyWagePaise: DEFAULT_BUSINESS_SETTINGS.default_daily_wage_paise,
      halfDayMultiplierBps: DEFAULT_BUSINESS_SETTINGS.half_day_multiplier_bps,
      orderCategories: parseStringArray(DEFAULT_BUSINESS_SETTINGS.order_categories_json),
      productCategories: parseStringArray(DEFAULT_BUSINESS_SETTINGS.product_categories_json),
      serviceCategories: parseStringArray(DEFAULT_BUSINESS_SETTINGS.service_categories_json),
      materialCategories: parseStringArray(DEFAULT_BUSINESS_SETTINGS.material_categories_json),
      expenseCategories: parseStringArray(DEFAULT_BUSINESS_SETTINGS.expense_categories_json),
      paymentMethods: parseStringArray(DEFAULT_BUSINESS_SETTINGS.payment_methods_json),
      units: parseStringArray(DEFAULT_BUSINESS_SETTINGS.units_json),
      notificationPrefs: parseNotificationPrefs(DEFAULT_BUSINESS_SETTINGS.notification_prefs_json),
      updatedAt: null,
    };
  }
  return toApiSettings(settings);
}

export async function initializeMongoDomainDefaults(store: MongoDomainStore = defaultMongoDomainStore, session?: ClientSession, businessName?: string): Promise<void> {
  const initialize = async (activeSession?: ClientSession) => {
    const settings = store.database().collection<BusinessSettingsDocument>('business_settings');
    const existing = await settings.findOne({ _id: BUSINESS_SETTINGS_ID }, { session: activeSession });
    if (!existing) {
      await settings.insertOne({
        _id: BUSINESS_SETTINGS_ID,
        ...DEFAULT_BUSINESS_SETTINGS,
        business_name: businessName || DEFAULT_BUSINESS_SETTINGS.business_name,
        updated_at: new Date().toISOString(),
      }, { session: activeSession });
    } else if (businessName) {
      await settings.updateOne({ _id: BUSINESS_SETTINGS_ID }, { $set: { business_name: businessName, updated_at: new Date().toISOString() } }, { session: activeSession });
    }
    const categories = store.database().collection<EquipmentCategoryDocument>('equipment_categories');
    const defaults: EquipmentCategoryDocument[] = [
      { _id: 'eqcat-sound', name: 'Sound & PA Systems', tracking_mode: 'INDIVIDUAL', description: 'Mixers, speakers, microphones tracked individually by serial/unit', created_at: new Date().toISOString() },
      { _id: 'eqcat-light', name: 'Stage Lighting & Fixtures', tracking_mode: 'QUANTITY', description: 'PAR cans, sharpy beams, dimmers tracked in quantities', created_at: new Date().toISOString() },
      { _id: 'eqcat-truss', name: 'Truss, Stage & Rigging', tracking_mode: 'HYBRID', description: 'Truss sections & deck platforms with hybrid tracking', created_at: new Date().toISOString() },
      { _id: 'eqcat-cables', name: 'Power & Signal Cabling', tracking_mode: 'QUANTITY', description: 'XLR, DMX, power distro boxes', created_at: new Date().toISOString() },
    ];
    if (await categories.countDocuments({}, { session: activeSession }) === 0) {
      await categories.insertMany(defaults, { session: activeSession });
    }
  };
  if (session) return initialize(session);
  await runDomainTransaction(store, async activeSession => { await initialize(activeSession); return true; });
}

export async function updateBusinessSettings(
  input: unknown,
  adminId: string,
  store: MongoDomainStore = defaultMongoDomainStore
) {
  const body = businessSettingsSchema.parse(input);
  const now = nowISO();
  const updated = await runDomainTransaction(store, async (session: ClientSession) => {
    const collection = store.database().collection<BusinessSettingsDocument>('business_settings');
    const settings = settingsDocument(body, now);
    await collection.replaceOne({ _id: BUSINESS_SETTINGS_ID }, settings, { upsert: true, session });
    await writeMongoActivity(store, {
      adminId,
      action: 'SETTINGS_UPDATED',
      entityType: 'SETTINGS',
      entityId: BUSINESS_SETTINGS_ID,
      summary: 'Updated business settings & configuration',
    }, session);
    const row = await collection.findOne({ _id: BUSINESS_SETTINGS_ID }, { session });
    if (!row) throw new MongoDomainError('Updated business settings could not be read.', 500);
    return row;
  });
  return { settings: toApiSettings(updated) };
}
