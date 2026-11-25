import { getApps, initializeApp, cert } from 'firebase-admin/app'
import { getFirestore, Timestamp, FieldValue, FieldPath, AggregateField, DocumentSnapshot, Query } from 'firebase-admin/firestore'
import crypto from 'crypto'
import 'server-only'
import type { OnboardingDetailsInput, OnboardingRecord, OnboardingPlatformProgress, OtaPlatform } from './onboarding'
import type { PaginationRequest } from './pagination'
import { countNonSundayDaysInclusive, parseDateOnly, todayInTimeZone } from './date-only'
import type { HalfDayPeriod, HistoricalLeaveType, LeaveDurationType, LeavePayrollTreatment } from './leave'
import { calculatePayroll, currentPayrollMonth, parsePayrollMonth, PAYROLL_START_MONTH, payrollMonthEndDate, type MissingAttendanceDecision, type PayrollRecord, type PayrollStatus } from './payroll'
import { roundCurrency, sumCurrency, type FinanceInvoiceRecord, type FinanceOverview, type FinancePaymentRecord, type FinanceService, type PaymentMethod } from './finance'
import type { AdminNotificationPage } from './admin-notifications'

export type StaffRecord = {
  id: string
  employeeId?: string
  name: string
  email: string
  personalEmail?: string
  passwordHash: string
  active: boolean
  mustChangePassword: boolean
  sessionVersion: number
  phone?: string
  address?: string
  details?: string
  emergencyContactName?: string
  emergencyContactPhone?: string
  department?: string
  role?: string
  clientAccess: {
    revenueManagement: boolean
    otaOnboarding: boolean
  }
  annualCtc?: number
  activatedAt?: string
  createdAt?: string
  updatedAt?: string
}

export type PublicStaffRecord = Omit<StaffRecord, 'passwordHash' | 'sessionVersion'>

export type AdminRecord = {
  id: string
  email: string
  passwordHash: string
  active: boolean
  sessionVersion: number
  mfaEnabled: boolean
  mfaSecretEncrypted?: string
  mfaRecoveryCodeHashes: string[]
  mfaEnabledAt?: string
  createdAt?: string
  updatedAt?: string
}

const projectId = process.env.FIREBASE_PROJECT_ID
const clientEmail = process.env.FIREBASE_CLIENT_EMAIL

function normalizePrivateKey(value?: string) {
  if (!value) return undefined

  let normalized = value.trim()
  const hasMatchingQuotes =
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))

  if (hasMatchingQuotes) normalized = normalized.slice(1, -1)

  return normalized
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
}

export type PropertyStatus = 'pending' | 'active' | 'inactive'
export type PropertyType = 'hotel' | 'resort' | 'homestay' | 'serviced-apartment' | 'hostel' | 'other'

export type PropertyRecord = {
  id: string
  contractNumber: string
  name: string
  propertyType: PropertyType
  contactName: string
  contactEmail: string
  contactPhone: string
  gstNumber: string
  city: string
  address: string
  roomCount: number
  commissionPercent: number
  contractStartDate: string
  signedContractUrl: string
  status: PropertyStatus
  notes: string
  createdAt?: string
  updatedAt?: string
}

export type PropertyInput = Omit<PropertyRecord, 'id' | 'contractNumber' | 'createdAt' | 'updatedAt'>

const privateKey = normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY)

const isConfigured = !!(projectId && clientEmail && privateKey)

let initializationError: unknown = null
const FIREBASE_APP_NAME = 'profitpro-server'
let firebaseApp = getApps().find((app) => app.name === FIREBASE_APP_NAME)

if (isConfigured && !firebaseApp) {
  try {
    firebaseApp = initializeApp({
      credential: cert({ projectId, clientEmail, privateKey }),
    }, FIREBASE_APP_NAME)
  } catch (error) {
    initializationError = error
    console.error('Firebase Admin initialization failed. Check the Firebase credentials configured for this environment.', error)
  }
}

const db = isConfigured && firebaseApp && !initializationError ? getFirestore(firebaseApp) : null

export function isFirestoreConfigured() {
  return !!db
}

/** Read-only connectivity probe; a missing health document is valid. */
export async function checkFirestoreHealth(): Promise<void> {
  await ensureDb().collection('settings').doc('health-check').get()
}

function ensureDb() {
  if (!db) {
    const missingVars = [
      !process.env.FIREBASE_PROJECT_ID && 'FIREBASE_PROJECT_ID',
      !process.env.FIREBASE_CLIENT_EMAIL && 'FIREBASE_CLIENT_EMAIL',
      !process.env.FIREBASE_PRIVATE_KEY && 'FIREBASE_PRIVATE_KEY',
    ]
      .filter(Boolean)
      .join(', ')

    const message = missingVars ? `Missing environment variables: ${missingVars}` : 'Firebase credentials are present, but Firebase Admin initialization failed.'
    throw new Error(`Firestore not configured. ${message}`)
  }
  return db
}

const COLLECTIONS = {
  ADMINS: 'admins',
  STAFF: 'staff',
  PROPERTIES: 'properties',
  PROPERTY_CREDENTIALS: 'property_credentials',
    OTA_ONBOARDINGS: 'ota_onboardings',
  REVENUE_INVOICES: 'revenue_invoices',
  FINANCE_INVOICE_KEYS: 'finance_invoice_keys',
  FINANCE_INVOICES: 'finance_invoices',
  FINANCE_PAYMENTS: 'finance_payments',
  EXPENSES: 'expenses',
  EXPENSE_RECEIPTS: 'expense_receipts',
  WORK_SESSIONS: 'work_sessions',
  LEGACY_TIMESHEETS: 'timesheets',
  LEAVE_REQUESTS: 'leave_requests',
  ADMIN_NOTIFICATIONS: 'admin_notifications',
  ADMIN_NOTIFICATION_STATE: 'admin_notification_state',
  SALARIES: 'salaries',
  PAYROLL: 'payroll',
  AUDIT_LOG: 'audit_log',
  SETTINGS: 'settings',
} as const

const AUDIT_LOG_RETENTION_DAYS = 120
const AUDIT_LOG_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000
const WORK_SESSION_RETENTION_MONTHS = 3
const WORK_SESSION_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000

let lastWorkSessionPruneAt = 0
let workSessionPrunePromise: Promise<number> | null = null
let lastAuditLogPruneAt = 0
let auditLogPrunePromise: Promise<number> | null = null

function createDocumentId() {
  return crypto.randomUUID()
}

function toTitleCase(str: string): string {
  if (!str) return ''
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase())
}

function emailFromStaffName(name: string): string {
  const sanitizedName = name.trim().toLowerCase().replace(/\s+/g, '')
  if (!sanitizedName) throw new Error('Staff name cannot be empty.')
  return `${sanitizedName}@profitproz.com`
}

const mapTimestamp = (ts: unknown): string | undefined => {
  if (ts instanceof Timestamp) {
    return ts.toDate().toISOString()
  }
  return undefined
}

function mapDocToStaff(doc: DocumentSnapshot): StaffRecord {
  const data = doc.data() || {}

  return {
    id: doc.id,
    employeeId: data.employeeId || '',
    name: data.name || '',
    email: data.email || '',
    personalEmail: data.personalEmail || '',
    passwordHash: data.passwordHash || '',
    active: typeof data.active === 'boolean' ? data.active : true,
    mustChangePassword: typeof data.mustChangePassword === 'boolean' ? data.mustChangePassword : true,
    sessionVersion: Number.isInteger(data.sessionVersion) ? data.sessionVersion : 0,
    phone: data.phone || '',
    address: data.address || '',
    details: data.details || '',
    emergencyContactName: data.emergencyContactName || '',
    emergencyContactPhone: data.emergencyContactPhone || '',
    department: data.department || '',
    role: data.role || '',
    clientAccess: {
      revenueManagement: data.clientAccess?.revenueManagement === true,
      otaOnboarding: data.clientAccess?.otaOnboarding === true,
    },
    annualCtc: typeof data.annualCtc === 'number' ? data.annualCtc : 0,
    activatedAt: mapTimestamp(data.activatedAt),
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

function mapDocToAdmin(doc: DocumentSnapshot): AdminRecord {
  const data = doc.data() || {}

  return {
    id: doc.id,
    email: data.email || '',
    passwordHash: data.passwordHash || '',
    active: typeof data.active === 'boolean' ? data.active : true,
    sessionVersion: Number.isInteger(data.sessionVersion) ? data.sessionVersion : 0,
    mfaEnabled: data.mfaEnabled === true && typeof data.mfaSecretEncrypted === 'string' && data.mfaSecretEncrypted.length > 0,
    mfaSecretEncrypted: typeof data.mfaSecretEncrypted === 'string' ? data.mfaSecretEncrypted : undefined,
    mfaRecoveryCodeHashes: Array.isArray(data.mfaRecoveryCodeHashes) ? data.mfaRecoveryCodeHashes.filter((value: unknown): value is string => typeof value === 'string') : [],
    mfaEnabledAt: mapTimestamp(data.mfaEnabledAt),
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

export function toPublicStaff(staff: StaffRecord): PublicStaffRecord {
  const publicData: Partial<StaffRecord> = { ...staff }
  delete publicData.passwordHash
  delete publicData.sessionVersion
  return publicData as PublicStaffRecord
}

function mapDocToProperty(doc: DocumentSnapshot): PropertyRecord {
  const data = doc.data() || {}

  return {
    id: doc.id,
    contractNumber: typeof data.contractNumber === 'string' ? data.contractNumber : '',
    name: typeof data.name === 'string' ? data.name : '',
    propertyType: ['hotel', 'resort', 'homestay', 'serviced-apartment', 'hostel', 'other'].includes(data.propertyType) ? data.propertyType as PropertyType : 'hotel',
    contactName: typeof data.contactName === 'string' ? data.contactName : '',
    contactEmail: typeof data.contactEmail === 'string' ? data.contactEmail : '',
    contactPhone: typeof data.contactPhone === 'string' ? data.contactPhone : '',
    gstNumber: typeof data.gstNumber === 'string' ? data.gstNumber : '',
    city: typeof data.city === 'string' ? data.city : '',
    address: typeof data.address === 'string' ? data.address : '',
    roomCount: typeof data.roomCount === 'number' ? data.roomCount : 0,
    commissionPercent: typeof data.commissionPercent === 'number' ? data.commissionPercent : 0,
    contractStartDate: typeof data.contractStartDate === 'string' ? data.contractStartDate : '',
    status: data.status === 'active' && typeof data.signedContractUrl === 'string' && data.signedContractUrl ? 'active' : data.status === 'inactive' ? 'inactive' : 'pending',
    signedContractUrl: typeof data.signedContractUrl === 'string' ? data.signedContractUrl : '',
    notes: typeof data.notes === 'string' ? data.notes : '',
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

function mapDocToOnboarding(doc: DocumentSnapshot): OnboardingRecord {
  const data = doc.data() || {}
  const platforms = Array.isArray(data.platforms)
    ? data.platforms.flatMap((item: unknown) => {
        if (!item || typeof item !== 'object') return []
        const progress = item as Record<string, unknown>
        if (typeof progress.platform !== 'string') return []
        return [{
          platform: progress.platform as OtaPlatform,
          status: progress.status === 'live' ? 'live' as const : 'pending' as const,
          notes: typeof progress.notes === 'string' ? progress.notes : '',
        }]
      })
    : []

  return {
    id: doc.id,
    propertyName: typeof data.propertyName === 'string' ? data.propertyName : '',
    clientName: typeof data.clientName === 'string' ? data.clientName : '',
    propertyAddress: typeof data.propertyAddress === 'string' ? data.propertyAddress : '',
    emailAddress: typeof data.emailAddress === 'string' ? data.emailAddress : '',
    phone: typeof data.phone === 'string' ? data.phone : '',
    ratePerPlatform: typeof data.ratePerPlatform === 'number' ? data.ratePerPlatform : 0,
    invoiceNotes: typeof data.invoiceNotes === 'string' ? data.invoiceNotes : '',
    invoiceSequence: Number.isInteger(data.invoiceSequence) && data.invoiceSequence > 0 ? data.invoiceSequence : undefined,
    financeInvoiceId: typeof data.financeInvoiceId === 'string' ? data.financeInvoiceId : undefined,
    paymentStatus: data.paymentStatus === 'complete'
      ? 'complete'
      : data.paymentStatus === 'pending' || (Number.isInteger(data.invoiceSequence) && data.invoiceSequence > 0)
        ? 'pending'
        : 'not_invoiced',
    invoiceGeneratedAt: mapTimestamp(data.invoiceGeneratedAt),
    paymentCompletedAt: mapTimestamp(data.paymentCompletedAt),
    financePaymentRecordedAt: mapTimestamp(data.financePaymentRecordedAt),
    platforms,
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

export async function getStaffById(id: string): Promise<StaffRecord | null> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(id)
  const docSnap = await docRef.get()
  return docSnap.exists ? mapDocToStaff(docSnap) : null
}

export async function getStaffByEmail(email: string): Promise<StaffRecord | null> {
  const db = ensureDb()
  const staffCollection = db.collection(COLLECTIONS.STAFF)
  const q = staffCollection.where('email', '==', email.trim().toLowerCase()).limit(1)
  const snapshot = await q.get()

  return snapshot.empty ? null : mapDocToStaff(snapshot.docs[0])
}

export async function getAdminByEmail(email: string): Promise<AdminRecord | null> {
  const db = ensureDb()
  const adminCollection = db.collection(COLLECTIONS.ADMINS)
  const q = adminCollection.where('email', '==', email.trim().toLowerCase()).limit(1)
  const snapshot = await q.get()

  return snapshot.empty ? null : mapDocToAdmin(snapshot.docs[0])
}

export async function updateAdminPassword(id: string, passwordHash: string): Promise<AdminRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.ADMINS).doc(id)
  await docRef.update({
    passwordHash,
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })
  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) throw new Error('Admin account not found after update.')
  return mapDocToAdmin(updatedDoc)
}

export async function createStaffAccount(input: { name: string; email?: string; personalEmail: string; passwordHash: string; employeeId: string; department: string; role: string; annualCtc: number; clientAccess: StaffRecord['clientAccess'] }): Promise<StaffRecord> {
  const db = ensureDb()
  const generatedEmail = input.email?.trim().toLowerCase() || emailFromStaffName(input.name)
  const staffCollection = db.collection(COLLECTIONS.STAFF)

  const newDocRef = await db.runTransaction(async (transaction) => {
    const query = staffCollection.where('email', '==', generatedEmail).limit(1)
    const snapshot = await transaction.get(query)

    if (!snapshot.empty) {
      throw new Error('STAFF_EXISTS')
    }

    const employeeIdSnapshot = await transaction.get(staffCollection.where('employeeId', '==', input.employeeId).limit(1))
    if (!employeeIdSnapshot.empty) throw new Error('EMPLOYEE_ID_EXISTS')

    const docRef = staffCollection.doc() // Use auto-generated ID
    const newStaffData = {
      name: toTitleCase(input.name.trim()),
      email: generatedEmail,
      personalEmail: input.personalEmail.trim().toLowerCase(),
      employeeId: input.employeeId,
      passwordHash: input.passwordHash,
      active: false,
      mustChangePassword: true,
      sessionVersion: 0,
      phone: '',
      address: '',
      details: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      department: input.department,
      role: input.role,
      clientAccess: input.clientAccess,
      annualCtc: input.annualCtc,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }
    transaction.set(docRef, newStaffData)
    transaction.set(db.collection(COLLECTIONS.SALARIES).doc(docRef.id), {
      staffEmail: generatedEmail,
      baseSalary: input.annualCtc / 12,
      history: [{ baseSalary: input.annualCtc / 12, effectiveFromMonth: currentPayrollMonth() }],
      notes: 'Monthly salary calculated from annual CTC.',
      updatedAt: FieldValue.serverTimestamp(),
    })
    return docRef
  })

  const finalDoc = await newDocRef.get()
  if (!finalDoc.exists) {
    throw new Error('Failed to create and retrieve staff account.')
  }
  return mapDocToStaff(finalDoc)
}

export async function deleteStaffAccount(id: string, staffEmail: string) {
  const db = ensureDb()
  const normalizedEmail = staffEmail.trim().toLowerCase()
  const linkedCollections = [
    COLLECTIONS.WORK_SESSIONS,
    COLLECTIONS.LEGACY_TIMESHEETS,
    COLLECTIONS.LEAVE_REQUESTS,
    COLLECTIONS.SALARIES,
  ] as const

  const linkedSnapshots = await Promise.all(
    linkedCollections.map((collection) =>
      db.collection(collection).where('staffEmail', '==', normalizedEmail).get(),
    ),
  )

  // Deduplicate dependent documents by path before batching deletes.
  const linkedDocuments = new Map<string, FirebaseFirestore.DocumentReference>()
  linkedSnapshots.forEach((snapshot) => {
    snapshot.docs.forEach((document) => linkedDocuments.set(document.ref.path, document.ref))
  })

  const salaryRef = db.collection(COLLECTIONS.SALARIES).doc(id)
  linkedDocuments.set(salaryRef.path, salaryRef)

  // Firestore permits up to 500 writes per batch. Delete dependent records
  // first and the employee account last so a large cleanup never leaves an
  // orphaned account that can no longer be selected for retry.
  const references = [...linkedDocuments.values()]
  const maxBatchSize = 450
  for (let index = 0; index < references.length; index += maxBatchSize) {
    const batch = db.batch()
    references.slice(index, index + maxBatchSize).forEach((reference) => batch.delete(reference))
    await batch.commit()
  }

  await db.collection(COLLECTIONS.STAFF).doc(id).delete()
}

export async function enableAdminMfa(id: string, mfaSecretEncrypted: string, mfaRecoveryCodeHashes: string[]): Promise<AdminRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.ADMINS).doc(id)
  await docRef.update({
    mfaEnabled: true,
    mfaSecretEncrypted,
    mfaRecoveryCodeHashes,
    mfaEnabledAt: FieldValue.serverTimestamp(),
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })
  const updated = await docRef.get()
  if (!updated.exists) throw new Error('ADMIN_NOT_FOUND')
  return mapDocToAdmin(updated)
}

export async function disableAdminMfa(id: string): Promise<AdminRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.ADMINS).doc(id)
  await docRef.update({
    mfaEnabled: false,
    mfaSecretEncrypted: FieldValue.delete(),
    mfaRecoveryCodeHashes: FieldValue.delete(),
    mfaEnabledAt: FieldValue.delete(),
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })
  const updated = await docRef.get()
  if (!updated.exists) throw new Error('ADMIN_NOT_FOUND')
  return mapDocToAdmin(updated)
}

export async function consumeAdminMfaRecoveryCode(id: string, recoveryCodeHash: string): Promise<boolean> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.ADMINS).doc(id)
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) return false
    const hashes = Array.isArray(snapshot.data()?.mfaRecoveryCodeHashes)
      ? snapshot.data()!.mfaRecoveryCodeHashes.filter((value: unknown): value is string => typeof value === 'string')
      : []
    const index = hashes.indexOf(recoveryCodeHash)
    if (index < 0) return false
    hashes.splice(index, 1)
    transaction.update(docRef, { mfaRecoveryCodeHashes: hashes, updatedAt: FieldValue.serverTimestamp() })
    return true
  })
}

export async function updateStaffAccount(
  id: string,
  updates: Partial<Omit<StaffRecord, 'id' | 'passwordHash'>>,
  options: { salaryEffectiveFromMonth?: string } = {},
): Promise<StaffRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(id)

  const dataToUpdate: Record<string, unknown> = {
    ...updates,
    updatedAt: FieldValue.serverTimestamp(),
  }

  if (dataToUpdate.name && typeof dataToUpdate.name === 'string') {
    dataToUpdate.name = toTitleCase(dataToUpdate.name)
  }
  if (dataToUpdate.email && typeof dataToUpdate.email === 'string') {
    dataToUpdate.email = dataToUpdate.email.toLowerCase()
  }
  if (dataToUpdate.personalEmail && typeof dataToUpdate.personalEmail === 'string') {
    dataToUpdate.personalEmail = dataToUpdate.personalEmail.toLowerCase()
  }
  if (typeof updates.active === 'boolean') {
    dataToUpdate.sessionVersion = FieldValue.increment(1)
  }

  await db.runTransaction(async (transaction) => {
    const existing = await transaction.get(docRef)
    if (!existing.exists) throw new Error('STAFF_NOT_FOUND')
    const existingData = existing.data() || {}
    const salaryRef = db.collection(COLLECTIONS.SALARIES).doc(id)
    const updatesSalary = typeof dataToUpdate.annualCtc === 'number' || typeof dataToUpdate.email === 'string'
    const salarySnapshot = updatesSalary ? await transaction.get(salaryRef) : null

    if (typeof updates.active === 'boolean' && !existingData.activatedAt && (updates.active || existingData.active === true)) {
      dataToUpdate.activatedAt = FieldValue.serverTimestamp()
    }

    if (typeof dataToUpdate.email === 'string' && dataToUpdate.email !== existingData.email) {
      const duplicate = await transaction.get(db.collection(COLLECTIONS.STAFF).where('email', '==', dataToUpdate.email).limit(1))
      if (duplicate.docs.some((document) => document.id !== id)) throw new Error('STAFF_EXISTS')
    }
    if (typeof dataToUpdate.employeeId === 'string' && dataToUpdate.employeeId !== existingData.employeeId) {
      const duplicate = await transaction.get(db.collection(COLLECTIONS.STAFF).where('employeeId', '==', dataToUpdate.employeeId).limit(1))
      if (duplicate.docs.some((document) => document.id !== id)) throw new Error('EMPLOYEE_ID_EXISTS')
    }

    transaction.update(docRef, dataToUpdate)
    if (salarySnapshot) {
      const staffEmail = typeof dataToUpdate.email === 'string' ? dataToUpdate.email : String(existingData.email || '')
      const annualCtc = typeof dataToUpdate.annualCtc === 'number' ? dataToUpdate.annualCtc : Number(existingData.annualCtc || 0)
      const existingSalary = mapDocToSalary(salarySnapshot)
      let history = existingSalary.history.length
        ? existingSalary.history
        : [{ baseSalary: existingSalary.baseSalary || annualCtc / 12, effectiveFromMonth: PAYROLL_START_MONTH }]
      if (typeof dataToUpdate.annualCtc === 'number') {
        const effectiveFromMonth = options.salaryEffectiveFromMonth || currentPayrollMonth()
        history = [
          ...history.filter((entry) => entry.effectiveFromMonth !== effectiveFromMonth),
          { baseSalary: annualCtc / 12, effectiveFromMonth },
        ].sort((a, b) => a.effectiveFromMonth.localeCompare(b.effectiveFromMonth))
      }
      transaction.set(salaryRef, {
        staffEmail,
        baseSalary: annualCtc / 12,
        history,
        notes: 'Monthly salary calculated from annual CTC.',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true })
    }
  })

  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) {
    throw new Error('Document not found after update.')
  }
  return mapDocToStaff(updatedDoc)
}

export async function updateStaffProfile(staffId: string, input: { phone: string; address: string; details: string; emergencyContactName: string; emergencyContactPhone: string }): Promise<StaffRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(staffId)

  await docRef.update({
    phone: input.phone.trim(),
    address: input.address.trim(),
    details: input.details.trim(),
    emergencyContactName: input.emergencyContactName.trim(),
    emergencyContactPhone: input.emergencyContactPhone.trim(),
    updatedAt: FieldValue.serverTimestamp(),
  })

  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) {
    throw new Error('Document not found after update.')
  }
  return mapDocToStaff(updatedDoc)
}

export async function updateStaffPassword(staffId: string, passwordHash: string): Promise<StaffRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(staffId)

  await docRef.update({
    passwordHash: passwordHash,
    mustChangePassword: false,
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })

  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) {
    throw new Error('Document not found after update.')
  }
  return mapDocToStaff(updatedDoc)
}

export async function updateStaffPasswordAndFlag(staffId: string, passwordHash: string): Promise<StaffRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(staffId)
  await docRef.update({
    passwordHash: passwordHash,
    mustChangePassword: true,
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })
  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) {
    throw new Error('Document not found after update.')
  }
  return mapDocToStaff(updatedDoc)
}

export type ExpenseRecord = {
  id: string
  staffEmail: string
  staffName: string
  title: string
  city: string
  expenseType: 'travel' | 'food' | 'fuel' | 'other'
  customExpenseType: string
  description: string
  amount: number
  notes: string
  receiptName: string
  receiptUrl?: string
  receiptDataUrl?: string
  status: 'pending' | 'approved' | 'rejected'
  decisionNote?: string
  approvedAt?: string
  rejectedAt?: string
  createdAt?: string
  updatedAt?: string
  submittedByRole?: 'admin' | 'staff'
  expenseDate: string
  paymentStatus: 'unpaid' | 'paid'
  paidAt?: string
}

export type AuditLogRecord = {
  id: string
  timestamp: string
  actorEmail: string
  action: string // e.g., 'STAFF_CREATE', 'STAFF_DELETE', 'PASSWORD_RESET'
  targetId: string
  details: string
  changes?: Record<string, { from: any; to: any }>
}

export type WorkSessionRecord = {
  id: string
  staffEmail: string
  workDate: string
  startedAt: string
  endedAt?: string
  durationMinutes: number
  notes: string
  status: 'active' | 'completed'
  expiresAt?: string
  createdAt?: string
  updatedAt?: string
}

export type SalaryRecord = {
  id: string
  staffEmail: string
  baseSalary: number
  history: Array<{ baseSalary: number; effectiveFromMonth: string }>
  notes: string
  updatedAt?: string
}

function mapDocToExpense(doc: DocumentSnapshot): ExpenseRecord {
  const data = doc.data() || {}
  const readStatus = (status?: string): 'pending' | 'approved' | 'rejected' => {
    return status === 'approved' || status === 'rejected' ? status : 'pending'
  }

  return {
    id: doc.id,
    staffEmail: data.staffEmail || '',
    staffName: data.staffName || data.staffEmail || '',
    title: data.title || '',
    city: data.city || '',
    expenseType: ['travel', 'food', 'fuel', 'other'].includes(data.expenseType) ? data.expenseType : 'other',
    customExpenseType: typeof data.customExpenseType === 'string' ? data.customExpenseType : '',
    description: data.description || data.notes || '',
    amount: typeof data.amount === 'number' && Number.isFinite(data.amount) ? roundCurrency(data.amount) : 0,
    notes: data.notes || '',
    receiptName: data.receiptName || '',
    receiptUrl: data.receiptUrl || '',
    receiptDataUrl: data.receiptDataUrl || '',
    status: readStatus(data.status),
    decisionNote: data.decisionNote || '',
    approvedAt: mapTimestamp(data.approvedAt),
    rejectedAt: mapTimestamp(data.rejectedAt),
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
    submittedByRole: data.submittedByRole === 'admin' ? 'admin' : 'staff',
    expenseDate: typeof data.expenseDate === 'string' ? data.expenseDate : mapTimestamp(data.createdAt)?.slice(0, 10) || '',
    paymentStatus: data.paymentStatus === 'paid' ? 'paid' : 'unpaid',
    paidAt: mapTimestamp(data.paidAt),
  }
}

function mapDocToWorkSession(doc: DocumentSnapshot): WorkSessionRecord {
  const data = doc.data() || {}
  return {
    id: doc.id,
    staffEmail: data.staffEmail || '',
    workDate: data.workDate || '',
    startedAt: mapTimestamp(data.startedAt) || '',
    endedAt: mapTimestamp(data.endedAt),
    durationMinutes: typeof data.durationMinutes === 'number' ? data.durationMinutes : 0,
    notes: data.notes || '',
    status: data.status === 'completed' ? 'completed' : 'active',
    expiresAt: mapTimestamp(data.expiresAt),
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

function mapDocToSalary(doc: DocumentSnapshot): SalaryRecord {
  const data = doc.data() || {}
  const history = Array.isArray(data.history)
    ? data.history
        .filter((entry: unknown): entry is { baseSalary: number; effectiveFromMonth: string } => {
          if (!entry || typeof entry !== 'object') return false
          const value = entry as Record<string, unknown>
          return typeof value.baseSalary === 'number'
            && Number.isFinite(value.baseSalary)
            && value.baseSalary >= 0
            && typeof value.effectiveFromMonth === 'string'
            && parsePayrollMonth(value.effectiveFromMonth) !== null
        })
        .sort((a, b) => a.effectiveFromMonth.localeCompare(b.effectiveFromMonth))
    : []

  return {
    id: doc.id,
    staffEmail: data.staffEmail || '',
    baseSalary: data.baseSalary || 0,
    history,
    notes: data.notes || '',
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

export async function listStaffAccounts() {
  if (!db) return []
  const snapshot = await db.collection(COLLECTIONS.STAFF).get()
  return snapshot.docs.map(mapDocToStaff)
}

function mapDocToPayroll(doc: DocumentSnapshot): PayrollRecord {
  const data = doc.data() || {}
  const status: PayrollStatus = data.status === 'calculated' || data.status === 'approved' || data.status === 'paid' ? data.status : 'draft'
  const history = Array.isArray(data.statusHistory) ? data.statusHistory : []
  const storedMonth = typeof data.month === 'string' ? data.month : ''
  const month = parsePayrollMonth(storedMonth) ? storedMonth : PAYROLL_START_MONTH
  const monthEndDate = payrollMonthEndDate(month)
  const storedCalculationThroughDate = typeof data.calculationThroughDate === 'string' ? data.calculationThroughDate : ''
  const calculationThroughDate = parseDateOnly(storedCalculationThroughDate) && storedCalculationThroughDate.startsWith(`${month}-`) && storedCalculationThroughDate <= monthEndDate
    ? storedCalculationThroughDate
    : monthEndDate
  const inferredCompletedThroughDate = calculationThroughDate < monthEndDate
    ? new Date(Date.parse(`${calculationThroughDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
    : monthEndDate
  const storedCompletedThroughDate = typeof data.completedThroughDate === 'string' ? data.completedThroughDate : ''
  const missingAttendanceDates = Array.isArray(data.missingAttendanceDates) ? data.missingAttendanceDates.filter((value: unknown): value is string => typeof value === 'string') : []
  const missingAttendanceUnits = data.missingAttendanceUnits && typeof data.missingAttendanceUnits === 'object'
    ? Object.fromEntries(Object.entries(data.missingAttendanceUnits).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0 && entry[1] <= 1))
    : Object.fromEntries(missingAttendanceDates.map((date) => [date, 1]))
  const approvedLeaveDates = Array.isArray(data.approvedLeaveDates) ? data.approvedLeaveDates.filter((value: unknown): value is string => typeof value === 'string') : []
  const approvedLeaveUnits = data.approvedLeaveUnits && typeof data.approvedLeaveUnits === 'object'
    ? Object.fromEntries(Object.entries(data.approvedLeaveUnits).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0 && entry[1] <= 1))
    : Object.fromEntries(approvedLeaveDates.map((date) => [date, 1]))
  const storedCasualLeaveUsed = Number(data.casualLeaveUsed) || 0
  let remainingHistoricalCl = storedCasualLeaveUsed
  const approvedLeaveLopUnits = data.approvedLeaveLopUnits && typeof data.approvedLeaveLopUnits === 'object'
    ? Object.fromEntries(Object.entries(data.approvedLeaveLopUnits).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= 0 && entry[1] <= 1))
    : Object.fromEntries(approvedLeaveDates.map((date) => {
        const unit = approvedLeaveUnits[date] || 1
        const clUnit = Math.min(remainingHistoricalCl, unit)
        remainingHistoricalCl -= clUnit
        return [date, unit - clUnit]
      }))
  return {
    id: doc.id,
    month,
    employeeId: typeof data.employeeId === 'string' ? data.employeeId : '',
    staffId: typeof data.staffId === 'string' ? data.staffId : '',
    employeeName: typeof data.employeeName === 'string' ? data.employeeName : '',
    staffEmail: typeof data.staffEmail === 'string' ? data.staffEmail : '',
    designation: typeof data.designation === 'string' ? data.designation : '',
    department: typeof data.department === 'string' ? data.department : '',
    monthlySalary: Number(data.monthlySalary) || 0,
    annualCtc: Number(data.annualCtc) || 0,
    employmentStartDate: typeof data.employmentStartDate === 'string' && parseDateOnly(data.employmentStartDate) ? data.employmentStartDate : undefined,
    totalCalendarDays: Number(data.totalCalendarDays) || 0,
    sundayHolidays: Number(data.sundayHolidays) || 0,
    totalWorkingDays: Number(data.totalWorkingDays) || 0,
    daysPresent: Number(data.daysPresent) || 0,
    openingCasualLeaveBalance: Number(data.openingCasualLeaveBalance) || 0,
    casualLeaveEntitlement: Number(data.casualLeaveEntitlement) || 1,
    casualLeaveAvailable: Number(data.casualLeaveAvailable) || ((Number(data.openingCasualLeaveBalance) || 0) + 1),
    casualLeaveUsed: storedCasualLeaveUsed,
    closingCasualLeaveBalance: Number.isFinite(Number(data.closingCasualLeaveBalance))
      ? Number(data.closingCasualLeaveBalance)
      : Math.max(0, (Number(data.openingCasualLeaveBalance) || 0) + 1 - (Number(data.casualLeaveUsed) || 0)),
    missingAttendanceDays: Number(data.missingAttendanceDays) || 0,
    missingAttendanceDates,
    missingAttendanceUnits,
    missingAttendanceDecisions: data.missingAttendanceDecisions && typeof data.missingAttendanceDecisions === 'object'
      ? Object.fromEntries(Object.entries(data.missingAttendanceDecisions).filter((entry): entry is [string, MissingAttendanceDecision] => entry[1] === 'lop' || entry[1] === 'ignored'))
      : {},
    missingAttendanceLopDays: Number(data.missingAttendanceLopDays) || 0,
    lopDays: Number(data.lopDays) || 0,
    payableDays: Number(data.payableDays) || 0,
    grossSalary: Number(data.grossSalary) || 0,
    lopDeduction: Number(data.lopDeduction) || 0,
    netSalary: Number(data.netSalary) || 0,
    attendanceDates: Array.isArray(data.attendanceDates) ? data.attendanceDates.filter((value: unknown): value is string => typeof value === 'string') : [],
    approvedLeaveDates,
    approvedLeaveIds: Array.isArray(data.approvedLeaveIds) ? data.approvedLeaveIds.filter((value: unknown): value is string => typeof value === 'string') : [],
    approvedLeaveUnits,
    approvedLeaveLopUnits,
    status,
    snapshotVersion: 1,
    sourceFingerprint: typeof data.sourceFingerprint === 'string' ? data.sourceFingerprint : undefined,
    statusHistory: history.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return []
      const value = entry as Record<string, unknown>
      const to = value.to
      if (to !== 'draft' && to !== 'calculated' && to !== 'approved' && to !== 'paid') return []
      const from = value.from
      return [{
        from: from === 'draft' || from === 'calculated' || from === 'approved' || from === 'paid' ? from : null,
        to,
        actorEmail: typeof value.actorEmail === 'string' ? value.actorEmail : '',
        at: typeof value.at === 'string' ? value.at : '',
      }]
    }),
    calculationThroughDate,
    completedThroughDate: parseDateOnly(storedCompletedThroughDate) && storedCompletedThroughDate <= calculationThroughDate
      ? storedCompletedThroughDate
      : inferredCompletedThroughDate,
    generatedAt: mapTimestamp(data.generatedAt) || (typeof data.generatedAt === 'string' ? data.generatedAt : ''),
    generatedBy: typeof data.generatedBy === 'string' ? data.generatedBy : '',
    calculatedAt: mapTimestamp(data.calculatedAt),
    approvedAt: mapTimestamp(data.approvedAt),
    approvedBy: typeof data.approvedBy === 'string' ? data.approvedBy : undefined,
    paidAt: mapTimestamp(data.paidAt),
    paidBy: typeof data.paidBy === 'string' ? data.paidBy : undefined,
    refreshedAt: mapTimestamp(data.refreshedAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

function mapDocToFinanceInvoice(doc: DocumentSnapshot): FinanceInvoiceRecord {
  const data = doc.data() || {}
  const otaSnapshot = data.otaSnapshot && typeof data.otaSnapshot === 'object' ? data.otaSnapshot as Record<string, unknown> : null
  const amount = typeof data.amount === 'number' && Number.isFinite(data.amount) ? roundCurrency(data.amount) : 0
  const paidAmount = typeof data.paidAmount === 'number' && Number.isFinite(data.paidAmount) ? roundCurrency(data.paidAmount) : 0
  return {
    id: doc.id,
    service: data.service === 'ota_onboarding' ? 'ota_onboarding' : 'revenue_management',
    sourceId: typeof data.sourceId === 'string' ? data.sourceId : '',
    invoiceNumber: typeof data.invoiceNumber === 'string' ? data.invoiceNumber : '',
    clientName: typeof data.clientName === 'string' ? data.clientName : '',
    propertyName: typeof data.propertyName === 'string' ? data.propertyName : '',
    invoiceDate: typeof data.invoiceDate === 'string' ? data.invoiceDate : '',
    dueDate: typeof data.dueDate === 'string' ? data.dueDate : '',
    billingPeriod: typeof data.billingPeriod === 'string' ? data.billingPeriod : '',
    amount,
    paidAmount,
    balanceAmount: roundCurrency(Math.max(0, amount - paidAmount)),
    status: data.status === 'paid' || data.status === 'cancelled' ? data.status : 'pending',
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
    paidAt: mapTimestamp(data.paidAt),
    reportUrl: typeof data.reportUrl === 'string' ? data.reportUrl : undefined,
    otaSnapshot: otaSnapshot ? {
      propertyAddress: typeof otaSnapshot.propertyAddress === 'string' ? otaSnapshot.propertyAddress : '',
      emailAddress: typeof otaSnapshot.emailAddress === 'string' ? otaSnapshot.emailAddress : '',
      phone: typeof otaSnapshot.phone === 'string' ? otaSnapshot.phone : '',
      platforms: Array.isArray(otaSnapshot.platforms) ? otaSnapshot.platforms.filter((platform): platform is OtaPlatform => typeof platform === 'string') : [],
      ratePerPlatform: typeof otaSnapshot.ratePerPlatform === 'number' && Number.isFinite(otaSnapshot.ratePerPlatform) ? otaSnapshot.ratePerPlatform : 0,
      invoiceNotes: typeof otaSnapshot.invoiceNotes === 'string' ? otaSnapshot.invoiceNotes : '',
    } : undefined,
  }
}

function mapDocToFinancePayment(doc: DocumentSnapshot): FinancePaymentRecord {
  const data = doc.data() || {}
  return {
    id: doc.id,
    invoiceId: typeof data.invoiceId === 'string' ? data.invoiceId : '',
    service: data.service === 'ota_onboarding' ? 'ota_onboarding' : 'revenue_management',
    invoiceNumber: typeof data.invoiceNumber === 'string' ? data.invoiceNumber : '',
    amount: typeof data.amount === 'number' && Number.isFinite(data.amount) ? roundCurrency(data.amount) : 0,
    paymentDate: typeof data.paymentDate === 'string' ? data.paymentDate : '',
    method: ['upi', 'neft', 'rtgs', 'bank_transfer', 'other'].includes(data.method) ? data.method as PaymentMethod : 'other',
    reference: typeof data.reference === 'string' ? data.reference : '',
    notes: typeof data.notes === 'string' ? data.notes : '',
    recordedBy: typeof data.recordedBy === 'string' ? data.recordedBy : '',
    correctedBy: typeof data.correctedBy === 'string' ? data.correctedBy : undefined,
    createdAt: mapTimestamp(data.createdAt),
    updatedAt: mapTimestamp(data.updatedAt),
  }
}

export type PageResult<T> = { items: T[]; nextCursor: string | null }

async function paginateQuery<T>(query: Query, map: (document: DocumentSnapshot) => T, page: PaginationRequest): Promise<PageResult<T>> {
  let paged = query.orderBy(FieldPath.documentId())
  if (page.cursor) paged = paged.startAfter(page.cursor)
  const snapshot = await paged.limit(page.limit + 1).get()
  const hasMore = snapshot.docs.length > page.limit
  const documents = hasMore ? snapshot.docs.slice(0, page.limit) : snapshot.docs
  return { items: documents.map(map), nextCursor: hasMore ? documents.at(-1)?.id || null : null }
}

export function listStaffAccountsPage(page: PaginationRequest) {
  return paginateQuery(ensureDb().collection(COLLECTIONS.STAFF), mapDocToStaff, page)
}

export type DashboardSummary = {
  staffCount: number
  activeWorkSessions: number
  pendingExpenses: number
  approvedExpenseTotal: number
}

function isMissingIndexError(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)) return false
  const code = (error as { code?: unknown }).code
  return code === 9 || code === 'failed-precondition' || code === 'FAILED_PRECONDITION'
}

async function getApprovedExpenseTotal(query: Query) {
  try {
    const aggregate = await query.aggregate({ total: AggregateField.sum('amount') }).get()
    return Number(aggregate.data().total || 0)
  } catch (error) {
    if (!isMissingIndexError(error)) throw error

    // A newly deployed aggregate index can take time to build. Keep the
    // dashboard available during that window, selecting only the required field.
    const snapshot = await query.select('amount').get()
    return snapshot.docs.reduce((total, document) => {
      const amount = document.data().amount
      return total + (typeof amount === 'number' && Number.isFinite(amount) ? amount : 0)
    }, 0)
  }
}

export async function getDashboardSummary(staffEmail?: string): Promise<DashboardSummary> {
  const db = ensureDb()
  const email = staffEmail?.trim().toLowerCase()
  let expensePendingQuery: Query = db.collection(COLLECTIONS.EXPENSES).where('status', '==', 'pending')
  let expenseApprovedQuery: Query = db.collection(COLLECTIONS.EXPENSES).where('status', '==', 'approved')
  if (email) {
    expensePendingQuery = expensePendingQuery.where('staffEmail', '==', email)
    expenseApprovedQuery = expenseApprovedQuery.where('staffEmail', '==', email)
  }
  const activeWorkPromise = email
    ? (async () => {
        const staffSessions = db.collection(COLLECTIONS.WORK_SESSIONS).where('staffEmail', '==', email)
        try {
          return (await staffSessions.where('status', '==', 'active').count().get()).data().count
        } catch (error) {
          if (!isMissingIndexError(error)) throw error
          const snapshot = await staffSessions.select('status').get()
          return snapshot.docs.filter((document) => document.data().status === 'active').length
        }
      })()
    : db.collection(COLLECTIONS.WORK_SESSIONS).where('status', '==', 'active').count().get()
        .then((snapshot) => snapshot.data().count)
  const [staffCount, activeWorkSessions, expenseCount, approvedTotal] = await Promise.all([
    email ? Promise.resolve({ data: () => ({ count: 0 }) }) : db.collection(COLLECTIONS.STAFF).count().get(),
    activeWorkPromise,
    expensePendingQuery.count().get(),
    getApprovedExpenseTotal(expenseApprovedQuery),
  ])
  return {
    staffCount: staffCount.data().count,
    activeWorkSessions,
    pendingExpenses: expenseCount.data().count,
    approvedExpenseTotal: approvedTotal,
  }
}

export async function listProperties(): Promise<PropertyRecord[]> {
  const db = ensureDb()
  const snapshot = await db.collection(COLLECTIONS.PROPERTIES).get()
  return snapshot.docs.map(mapDocToProperty)
}

export function listPropertiesPage(page: PaginationRequest) {
  return paginateQuery(ensureDb().collection(COLLECTIONS.PROPERTIES), mapDocToProperty, page)
}

export async function listOnboardings(): Promise<OnboardingRecord[]> {
  const db = ensureDb()
  const snapshot = await db.collection(COLLECTIONS.OTA_ONBOARDINGS).get()
  return snapshot.docs.map(mapDocToOnboarding)
}

export function listOnboardingsPage(page: PaginationRequest) {
  return paginateQuery(ensureDb().collection(COLLECTIONS.OTA_ONBOARDINGS), mapDocToOnboarding, page)
}

export async function createOnboarding(input: OnboardingDetailsInput): Promise<OnboardingRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(createDocumentId())
  const platforms: OnboardingPlatformProgress[] = input.platforms.map((platform) => ({ platform, status: 'pending', notes: '' }))
  await docRef.set({ ...input, platforms, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() })
  return mapDocToOnboarding(await docRef.get())
}

export async function updateOnboardingDetails(id: string, input: OnboardingDetailsInput): Promise<OnboardingRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(id)

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('ONBOARDING_NOT_FOUND')
    const existing = mapDocToOnboarding(snapshot)
    const existingPlatforms = new Map(existing.platforms.map((progress) => [progress.platform, progress]))
    const platforms = input.platforms.map((platform) => existingPlatforms.get(platform) || { platform, status: 'pending' as const, notes: '' })
    transaction.update(docRef, { ...input, platforms, updatedAt: FieldValue.serverTimestamp() })
  })

  return mapDocToOnboarding(await docRef.get())
}

export async function updateOnboardingPlatform(id: string, input: OnboardingPlatformProgress): Promise<OnboardingRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(id)

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('ONBOARDING_NOT_FOUND')
    const record = mapDocToOnboarding(snapshot)
    const index = record.platforms.findIndex((item) => item.platform === input.platform)
    if (index === -1) throw new Error('ONBOARDING_PLATFORM_NOT_FOUND')
    const platforms = [...record.platforms]
    platforms[index] = input
    transaction.update(docRef, { platforms, updatedAt: FieldValue.serverTimestamp() })
  })

  return mapDocToOnboarding(await docRef.get())
}

export async function deleteOnboarding(id: string): Promise<void> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(id)
  const [snapshot, financeSnapshot] = await Promise.all([
    docRef.get(),
    db.collection(COLLECTIONS.FINANCE_INVOICES).where('sourceId', '==', id).get(),
  ])
  if (!snapshot.exists) throw new Error('ONBOARDING_NOT_FOUND')
  if (financeSnapshot.docs.some((invoice) => invoice.data().status !== 'cancelled')) throw new Error('SOURCE_HAS_FINANCE_HISTORY')
  await docRef.delete()
}

type InvoiceSnapshotInput = { invoiceDate: string; dueDate: string; amount: number; billingPeriod?: string; reportUrl?: string; actorEmail: string }

function serviceInvoiceNumber(service: FinanceService, sequence: number, invoiceDate: string) {
  const [year, month] = invoiceDate.split('-')
  return `PP-${service === 'ota_onboarding' ? 'OTA' : 'RMS'}-${month}-${year.slice(-2)}-${String(sequence).padStart(3, '0')}`
}

export async function getOrCreateOnboardingInvoiceSequence(id: string, input: InvoiceSnapshotInput): Promise<{ sequence: number; onboarding: OnboardingRecord; invoice: FinanceInvoiceRecord; created: boolean }> {
  const db = ensureDb()
  const invoiceAmount = roundCurrency(input.amount)
  const onboardingRef = db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(id)
  const counterRef = db.collection(COLLECTIONS.SETTINGS).doc('ota-invoice-sequence')
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()

  const result = await db.runTransaction(async (transaction) => {
    const onboardingSnapshot = await transaction.get(onboardingRef)
    if (!onboardingSnapshot.exists) throw new Error('ONBOARDING_NOT_FOUND')
    const onboardingData = onboardingSnapshot.data() || {}
    const currentFinanceInvoiceId = typeof onboardingData.financeInvoiceId === 'string' && onboardingData.financeInvoiceId
      ? onboardingData.financeInvoiceId
      : `ota_${id}`
    const currentFinanceRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(currentFinanceInvoiceId)
    const financeSnapshot = await transaction.get(currentFinanceRef)
    const otaSnapshot = {
      propertyAddress: typeof onboardingData.propertyAddress === 'string' ? onboardingData.propertyAddress : '',
      emailAddress: typeof onboardingData.emailAddress === 'string' ? onboardingData.emailAddress : '',
      phone: typeof onboardingData.phone === 'string' ? onboardingData.phone : '',
      platforms: Array.isArray(onboardingData.platforms) ? onboardingData.platforms.flatMap((item: unknown) => item && typeof item === 'object' && typeof (item as { platform?: unknown }).platform === 'string' ? [(item as { platform: string }).platform] : []) : [],
      ratePerPlatform: typeof onboardingData.ratePerPlatform === 'number' ? onboardingData.ratePerPlatform : 0,
      invoiceNotes: typeof onboardingData.invoiceNotes === 'string' ? onboardingData.invoiceNotes : '',
    }

    const existingSequence = onboardingSnapshot.data()?.invoiceSequence
    if (Number.isInteger(existingSequence) && existingSequence > 0) {
      const existingInvoiceCancelled = financeSnapshot.exists && financeSnapshot.data()?.status === 'cancelled'
      if (existingInvoiceCancelled) {
        // Continue below to issue a replacement with a new immutable invoice number.
      } else {
      if (onboardingSnapshot.data()?.paymentStatus !== 'complete') {
        transaction.update(onboardingRef, {
          paymentStatus: 'pending',
          invoiceGeneratedAt: onboardingSnapshot.data()?.invoiceGeneratedAt || FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
      if (!financeSnapshot.exists) {
        transaction.set(currentFinanceRef, {
          service: 'ota_onboarding', sourceId: id, invoiceNumber: serviceInvoiceNumber('ota_onboarding', existingSequence as number, input.invoiceDate),
          clientName: onboardingSnapshot.data()?.clientName || '', propertyName: onboardingSnapshot.data()?.propertyName || '',
          invoiceDate: input.invoiceDate, dueDate: input.dueDate, billingPeriod: input.billingPeriod || '', amount: invoiceAmount,
          otaSnapshot,
          paidAmount: 0,
          status: 'pending',
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        })
        transaction.set(auditRef, { timestamp: FieldValue.serverTimestamp(), actorEmail: input.actorEmail.trim().toLowerCase(), action: 'ONBOARDING_INVOICE_NUMBER_ASSIGN', targetId: id, details: `OTA onboarding invoice sequence ${String(existingSequence).padStart(3, '0')} restored.` })
      }
      return { sequence: existingSequence as number, invoiceId: currentFinanceInvoiceId, created: !financeSnapshot.exists }
      }
    }

    const counterSnapshot = await transaction.get(counterRef)
    const lastSequence = counterSnapshot.exists && Number.isInteger(counterSnapshot.data()?.lastSequence)
      ? counterSnapshot.data()!.lastSequence as number
      : 0
    const nextSequence = lastSequence + 1
    const nextFinanceInvoiceId = `ota_${id}_${nextSequence}`
    const nextFinanceRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(nextFinanceInvoiceId)

    transaction.set(counterRef, { lastSequence: nextSequence, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    transaction.update(onboardingRef, {
      invoiceSequence: nextSequence,
      financeInvoiceId: nextFinanceInvoiceId,
      paymentStatus: 'pending',
      invoiceGeneratedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(nextFinanceRef, {
      service: 'ota_onboarding', sourceId: id, invoiceNumber: serviceInvoiceNumber('ota_onboarding', nextSequence, input.invoiceDate),
      clientName: onboardingSnapshot.data()?.clientName || '', propertyName: onboardingSnapshot.data()?.propertyName || '',
      invoiceDate: input.invoiceDate, dueDate: input.dueDate, billingPeriod: input.billingPeriod || '', amount: invoiceAmount,
      otaSnapshot,
      paidAmount: 0, status: 'pending', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(auditRef, { timestamp: FieldValue.serverTimestamp(), actorEmail: input.actorEmail.trim().toLowerCase(), action: 'ONBOARDING_INVOICE_NUMBER_ASSIGN', targetId: id, details: `OTA onboarding invoice sequence ${String(nextSequence).padStart(3, '0')} assigned.` })
    return { sequence: nextSequence, invoiceId: nextFinanceInvoiceId, created: true }
  })

  if (result.created) requestAuditLogPrune()
  const financeRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(result.invoiceId)
  const [onboarding, invoice] = await Promise.all([onboardingRef.get(), financeRef.get()])
  return { sequence: result.sequence, onboarding: mapDocToOnboarding(onboarding), invoice: mapDocToFinanceInvoice(invoice), created: result.created }
}

export async function createRevenueInvoiceSequence(propertyId: string, input: InvoiceSnapshotInput): Promise<{ sequence: number; invoice: FinanceInvoiceRecord; created: boolean }> {
  const db = ensureDb()
  const invoiceAmount = roundCurrency(input.amount)
  const propertyRef = db.collection(COLLECTIONS.PROPERTIES).doc(propertyId)
  const counterRef = db.collection(COLLECTIONS.SETTINGS).doc('revenue-invoice-sequence')
  const invoiceRef = db.collection(COLLECTIONS.REVENUE_INVOICES).doc(createDocumentId())
  const invoiceKey = crypto.createHash('sha256').update(`${propertyId}\u0000${input.billingPeriod}`).digest('hex')
  const invoiceKeyRef = db.collection(COLLECTIONS.FINANCE_INVOICE_KEYS).doc(invoiceKey)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  // Legacy records may not have an invoice-key document. Never truncate this
  // safety check: an older matching invoice must still prevent a duplicate.
  const legacyInvoicesQuery = db.collection(COLLECTIONS.FINANCE_INVOICES).where('sourceId', '==', propertyId)

  const result = await db.runTransaction(async (transaction) => {
    const property = await transaction.get(propertyRef)
    if (!property.exists) throw new Error('PROPERTY_NOT_FOUND')
    if (property.data()?.status !== 'active') throw new Error('PROPERTY_NOT_ACTIVE')
    const keySnapshot = await transaction.get(invoiceKeyRef)
    const keyedInvoiceId = keySnapshot.exists && typeof keySnapshot.data()?.invoiceId === 'string' ? keySnapshot.data()!.invoiceId as string : ''
    const keyedInvoiceSnapshot = keyedInvoiceId ? await transaction.get(db.collection(COLLECTIONS.FINANCE_INVOICES).doc(keyedInvoiceId)) : null
    let existingInvoice = keyedInvoiceSnapshot?.exists ? mapDocToFinanceInvoice(keyedInvoiceSnapshot) : null

    if (!existingInvoice || existingInvoice.status === 'cancelled') {
      const legacySnapshot = await transaction.get(legacyInvoicesQuery)
      existingInvoice = legacySnapshot.docs
        .map(mapDocToFinanceInvoice)
        .filter((invoice) => invoice.service === 'revenue_management' && invoice.billingPeriod === input.billingPeriod && invoice.status !== 'cancelled')
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0] || null
    }

    if (existingInvoice) {
      const sameSnapshot = existingInvoice.invoiceDate === input.invoiceDate
        && existingInvoice.dueDate === input.dueDate
        && Math.round(existingInvoice.amount * 100) === Math.round(invoiceAmount * 100)
        && (existingInvoice.reportUrl || '') === (input.reportUrl || '')
      if (!sameSnapshot) throw new Error(`REVENUE_INVOICE_CONFLICT:${existingInvoice.invoiceNumber}`)
      transaction.set(invoiceKeyRef, { invoiceId: existingInvoice.id, propertyId, billingPeriod: input.billingPeriod, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
      return { sequence: Number(existingInvoice.invoiceNumber.split('-').at(-1)) || 0, invoiceId: existingInvoice.id, created: false }
    }

    const counter = await transaction.get(counterRef)
    const lastSequence = Number.isInteger(counter.data()?.lastSequence) ? Number(counter.data()?.lastSequence) : 0
    const sequence = lastSequence + 1
    transaction.set(counterRef, { lastSequence: sequence, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    const invoiceNumber = serviceInvoiceNumber('revenue_management', sequence, input.invoiceDate)
    transaction.set(invoiceRef, { propertyId, sequence, invoiceNumber, status: 'generated', createdAt: FieldValue.serverTimestamp() })
    transaction.set(db.collection(COLLECTIONS.FINANCE_INVOICES).doc(invoiceRef.id), {
      service: 'revenue_management', sourceId: propertyId, invoiceNumber,
      clientName: property.data()?.contactName || property.data()?.name || '', propertyName: property.data()?.name || '',
      invoiceDate: input.invoiceDate, dueDate: input.dueDate, billingPeriod: input.billingPeriod || '', amount: invoiceAmount,
      reportUrl: input.reportUrl || '',
      paidAmount: 0, status: 'pending', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(invoiceKeyRef, { invoiceId: invoiceRef.id, propertyId, billingPeriod: input.billingPeriod, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() })
    transaction.set(auditRef, { timestamp: FieldValue.serverTimestamp(), actorEmail: input.actorEmail.trim().toLowerCase(), action: 'REVENUE_INVOICE_NUMBER_ASSIGN', targetId: propertyId, details: `Revenue invoice sequence ${String(sequence).padStart(3, '0')} assigned.` })
    return { sequence, invoiceId: invoiceRef.id, created: true }
  })
  if (result.created) requestAuditLogPrune()
  return { sequence: result.sequence, invoice: mapDocToFinanceInvoice(await db.collection(COLLECTIONS.FINANCE_INVOICES).doc(result.invoiceId).get()), created: result.created }
}

export async function getFinanceOverview(includeTables = true): Promise<FinanceOverview> {
  const db = ensureDb()
  const tableLimit = 100
  const invoicesQuery = db.collection(COLLECTIONS.FINANCE_INVOICES)
  const paymentsQuery = db.collection(COLLECTIONS.FINANCE_PAYMENTS)
  const expensesQuery = db.collection(COLLECTIONS.EXPENSES)
  const currentMonthStart = `${todayInTimeZone('Asia/Kolkata').slice(0, 7)}-01`
  const currentMonthStartTimestamp = Timestamp.fromDate(new Date(`${currentMonthStart}T00:00:00+05:30`))
  const aggregateSum = async (query: Query, field: string) => {
    const result = await query.aggregate({ total: AggregateField.sum(field) }).get()
    return roundCurrency(Number(result.data().total || 0))
  }
  const totalsPromise = (async () => {
    try {
      const [totalInvoiced, incomeReceived, revenueIncome, onboardingIncome, approvedExpenseTotal, paidExpenses, previousIncomeReceived, previousPaidExpenses] = await Promise.all([
        aggregateSum(invoicesQuery.where('status', 'in', ['pending', 'paid']), 'amount'),
        aggregateSum(paymentsQuery, 'amount'),
        aggregateSum(paymentsQuery.where('service', '==', 'revenue_management'), 'amount'),
        aggregateSum(paymentsQuery.where('service', '==', 'ota_onboarding'), 'amount'),
        aggregateSum(expensesQuery.where('status', '==', 'approved'), 'amount'),
        aggregateSum(expensesQuery.where('paymentStatus', '==', 'paid'), 'amount'),
        aggregateSum(paymentsQuery.where('paymentDate', '<', currentMonthStart), 'amount'),
        aggregateSum(expensesQuery.where('paidAt', '<', currentMonthStartTimestamp), 'amount'),
      ])
      return { totalInvoiced, incomeReceived, revenueIncome, onboardingIncome, approvedExpenseTotal, paidExpenses, previousMonthClosingBalance: sumCurrency([previousIncomeReceived, -previousPaidExpenses]) }
    } catch (error) {
      if (!isMissingIndexError(error)) throw error

      // Keep Finance available while newly declared aggregate indexes build.
      // Each collection is read once, selecting only fields needed for totals.
      const [invoiceTotals, paymentTotals, expenseTotals] = await Promise.all([
        invoicesQuery.select('amount', 'status').get(),
        paymentsQuery.select('amount', 'service', 'paymentDate').get(),
        expensesQuery.select('amount', 'status', 'paymentStatus', 'paidAt').get(),
      ])
      const amountOf = (data: Record<string, unknown>, field = 'amount') => typeof data[field] === 'number' && Number.isFinite(data[field]) ? data[field] as number : 0
      const activeInvoices = invoiceTotals.docs.filter((document) => document.data().status !== 'cancelled')
      const revenuePayments = paymentTotals.docs.filter((document) => document.data().service === 'revenue_management')
      const onboardingPayments = paymentTotals.docs.filter((document) => document.data().service === 'ota_onboarding')
      const approvedExpenses = expenseTotals.docs.filter((document) => document.data().status === 'approved')
      const paidExpenseDocs = expenseTotals.docs.filter((document) => document.data().paymentStatus === 'paid')
      const previousPaymentDocs = paymentTotals.docs.filter((document) => typeof document.data().paymentDate === 'string' && document.data().paymentDate < currentMonthStart)
      const previousPaidExpenseDocs = paidExpenseDocs.filter((document) => {
        const paidAt = mapTimestamp(document.data().paidAt)
        return !!paidAt && new Date(paidAt).getTime() < currentMonthStartTimestamp.toMillis()
      })
      return {
        totalInvoiced: sumCurrency(activeInvoices.map((document) => amountOf(document.data()))),
        incomeReceived: sumCurrency(paymentTotals.docs.map((document) => amountOf(document.data()))),
        revenueIncome: sumCurrency(revenuePayments.map((document) => amountOf(document.data()))),
        onboardingIncome: sumCurrency(onboardingPayments.map((document) => amountOf(document.data()))),
        approvedExpenseTotal: sumCurrency(approvedExpenses.map((document) => amountOf(document.data()))),
        paidExpenses: sumCurrency(paidExpenseDocs.map((document) => amountOf(document.data()))),
        previousMonthClosingBalance: sumCurrency([
          sumCurrency(previousPaymentDocs.map((document) => amountOf(document.data()))),
          -sumCurrency(previousPaidExpenseDocs.map((document) => amountOf(document.data()))),
        ]),
      }
    }
  })()
  const [invoiceSnapshot, paymentSnapshot, totals] = await Promise.all([
    includeTables ? invoicesQuery.orderBy('invoiceDate', 'desc').limit(tableLimit + 1).get() : Promise.resolve({ docs: [] }),
    includeTables ? paymentsQuery.orderBy('paymentDate', 'desc').limit(tableLimit + 1).get() : Promise.resolve({ docs: [] }),
    totalsPromise,
  ])
  const { totalInvoiced, incomeReceived, revenueIncome, onboardingIncome, approvedExpenseTotal, paidExpenses, previousMonthClosingBalance } = totals
  const activeInvoiceDocuments = invoiceSnapshot.docs.filter((document) => document.data().status !== 'cancelled')
  const invoicesTruncated = invoiceSnapshot.docs.length > tableLimit
  const paymentsTruncated = paymentSnapshot.docs.length > tableLimit
  const invoices = activeInvoiceDocuments.slice(0, tableLimit).map(mapDocToFinanceInvoice)
  const payments = paymentSnapshot.docs.slice(0, tableLimit).map(mapDocToFinancePayment)
  const unpaidExpenses = roundCurrency(Math.max(0, approvedExpenseTotal - paidExpenses))
  return {
    invoices,
    payments,
    totalInvoiced,
    incomeReceived,
    paidExpenses,
    unpaidExpenses,
    previousMonthClosingBalance,
    netCashBalance: sumCurrency([incomeReceived, -paidExpenses]),
    revenueIncome,
    onboardingIncome,
    invoicesTruncated,
    paymentsTruncated,
  }
}

export async function getFinancialExportData() {
  const db = ensureDb()
  const [properties, invoices, payments, expenses] = await Promise.all([
    db.collection(COLLECTIONS.PROPERTIES).get(),
    db.collection(COLLECTIONS.FINANCE_INVOICES).get(),
    db.collection(COLLECTIONS.FINANCE_PAYMENTS).get(),
    db.collection(COLLECTIONS.EXPENSES).get(),
  ])

  return {
    properties: properties.docs.map(mapDocToProperty),
    invoices: invoices.docs.map(mapDocToFinanceInvoice),
    payments: payments.docs.map(mapDocToFinancePayment),
    expenses: expenses.docs.map(mapDocToExpense),
  }
}

export async function listFinancePage(input: { kind: 'invoices' | 'payments'; cursor?: string; service?: string; status?: string; search?: string; from?: string; to?: string; limit?: number }) {
  const limit = input.limit === 100 ? 100 : 10
  const field = input.kind === 'invoices' ? 'invoiceDate' : 'paymentDate'
  let query: Query = ensureDb().collection(input.kind === 'invoices' ? COLLECTIONS.FINANCE_INVOICES : COLLECTIONS.FINANCE_PAYMENTS)
  if (input.from) query = query.where(field, '>=', input.from)
  if (input.to) query = query.where(field, '<=', input.to)
  query = query.orderBy(field, 'desc').orderBy(FieldPath.documentId(), 'desc')
  if (input.cursor) {
    let cursor: unknown
    try { cursor = JSON.parse(Buffer.from(input.cursor, 'base64url').toString()) } catch { throw new Error('INVALID_FINANCE_CURSOR') }
    if (!Array.isArray(cursor) || cursor.length !== 2 || !cursor.every((value) => typeof value === 'string') || !parseDateOnly(cursor[0]) || !cursor[1] || cursor[1].includes('/')) throw new Error('INVALID_FINANCE_CURSOR')
    query = query.startAfter(cursor[0], cursor[1])
  }
  const matches: DocumentSnapshot[] = []
  const search = (input.search || '').trim().toLowerCase()
  // Single-field ordering works with existing indexes. Scan only as needed for
  // legacy substring search and service/status filters; never cap results at 100.
  while (matches.length <= limit) {
    const batchSize = Math.max(search || (input.service && input.service !== 'all') || (input.status && input.status !== 'all') ? 32 : 11, limit + 1 - matches.length)
    const snapshot = await query.limit(batchSize).get()
    for (const document of snapshot.docs) {
      const data = document.data()
      if (input.kind === 'invoices' && data.status === 'cancelled') continue
      if (input.service && input.service !== 'all' && data.service !== input.service) continue
      if (input.kind === 'invoices' && input.status && input.status !== 'all' && data.status !== input.status) continue
      if (search && ![data.invoiceNumber, data.clientName, data.propertyName].some((value) => String(value || '').toLowerCase().includes(search))) continue
      matches.push(document)
    }
    if (snapshot.size < batchSize) break
    query = query.startAfter(snapshot.docs[snapshot.docs.length - 1])
    if (matches.length > limit) break
  }
  const hasMore = matches.length > limit
  const documents = matches.slice(0, limit)
  const last = documents[documents.length - 1]
  return {
    items: input.kind === 'invoices' ? documents.map(mapDocToFinanceInvoice) : documents.map(mapDocToFinancePayment),
    nextCursor: hasMore && last ? Buffer.from(JSON.stringify([last.get(field), last.id])).toString('base64url') : null,
  }
}

export async function financePaymentTotal(input: { service?: string; from?: string; to?: string }) {
  let query: Query = ensureDb().collection(COLLECTIONS.FINANCE_PAYMENTS)
  if (input.from) query = query.where('paymentDate', '>=', input.from)
  if (input.to) query = query.where('paymentDate', '<=', input.to)
  if (input.service && input.service !== 'all') query = query.where('service', '==', input.service)
  try {
    const snapshot = await query.aggregate({ total: AggregateField.sum('amount') }).get()
    return roundCurrency(Number(snapshot.data().total || 0))
  } catch (error) {
    if (!isMissingIndexError(error)) throw error
    // Existing deployments may not yet have the date/service aggregate index.
    let fallback: Query = ensureDb().collection(COLLECTIONS.FINANCE_PAYMENTS)
    if (input.from) fallback = fallback.where('paymentDate', '>=', input.from)
    if (input.to) fallback = fallback.where('paymentDate', '<=', input.to)
    const snapshot = await fallback.select('amount', 'service').get()
    return sumCurrency(snapshot.docs.filter((doc) => !input.service || input.service === 'all' || doc.get('service') === input.service).map((doc) => Number(doc.get('amount') || 0)))
  }
}

export async function financeIncomeByService(input: { from: string; to: string }) {
  const [revenueIncome, onboardingIncome] = await Promise.all([
    financePaymentTotal({ ...input, service: 'revenue_management' }),
    financePaymentTotal({ ...input, service: 'ota_onboarding' }),
  ])
  return { revenueIncome, onboardingIncome }
}

export async function getFinanceInvoiceById(id: string): Promise<FinanceInvoiceRecord | null> {
  const snapshot = await ensureDb().collection(COLLECTIONS.FINANCE_INVOICES).doc(id).get()
  return snapshot.exists ? mapDocToFinanceInvoice(snapshot) : null
}

export async function listRevenueFinanceInvoicesForProperty(propertyId: string): Promise<FinanceInvoiceRecord[]> {
  // This is loaded only when an admin opens one property's payment history.
  // Avoid a limit without an orderBy because that could silently omit a newer
  // month-wise invoice and expose the wrong payment action.
  const snapshot = await ensureDb().collection(COLLECTIONS.FINANCE_INVOICES).where('sourceId', '==', propertyId).get()
  return snapshot.docs
    .map(mapDocToFinanceInvoice)
    .filter((invoice) => invoice.service === 'revenue_management' && invoice.status !== 'cancelled')
    .sort((a, b) => (b.invoiceDate || b.createdAt || '').localeCompare(a.invoiceDate || a.createdAt || ''))
}

export async function getFinancePaymentByInvoiceId(invoiceId: string): Promise<FinancePaymentRecord | null> {
  const snapshot = await ensureDb().collection(COLLECTIONS.FINANCE_PAYMENTS).where('invoiceId', '==', invoiceId).limit(1).get()
  return snapshot.empty ? null : mapDocToFinancePayment(snapshot.docs[0])
}

export async function cancelFinanceInvoice(invoiceId: string, actorEmail: string): Promise<FinanceInvoiceRecord> {
  const db = ensureDb()
  const invoiceRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(invoiceId)
  const revenueInvoiceRef = db.collection(COLLECTIONS.REVENUE_INVOICES).doc(invoiceId)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()

  await db.runTransaction(async (transaction) => {
    const invoiceSnapshot = await transaction.get(invoiceRef)
    if (!invoiceSnapshot.exists) throw new Error('FINANCE_INVOICE_NOT_FOUND')
    const invoice = mapDocToFinanceInvoice(invoiceSnapshot)
    const onboardingRef = invoice.service === 'ota_onboarding' && invoice.sourceId
      ? db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(invoice.sourceId)
      : null
    const onboardingSnapshot = onboardingRef ? await transaction.get(onboardingRef) : null
    const revenueInvoiceSnapshot = invoice.service === 'revenue_management' ? await transaction.get(revenueInvoiceRef) : null
    if (invoice.status === 'cancelled') throw new Error('FINANCE_INVOICE_ALREADY_CANCELLED')
    if (invoice.status !== 'pending' || invoice.paidAmount > 0) throw new Error('FINANCE_INVOICE_HAS_PAYMENT')

    transaction.update(invoiceRef, {
      status: 'cancelled',
      cancelledAt: FieldValue.serverTimestamp(),
      cancelledBy: actorEmail.trim().toLowerCase(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    if (invoice.service === 'revenue_management') {
      if (revenueInvoiceSnapshot?.exists) {
        transaction.update(revenueInvoiceRef, {
          status: 'cancelled',
          cancelledAt: FieldValue.serverTimestamp(),
        })
      }
    }
    if (onboardingRef && onboardingSnapshot?.exists) {
      const onboardingData = onboardingSnapshot.data() || {}
      const linkedInvoiceId = typeof onboardingData.financeInvoiceId === 'string' ? onboardingData.financeInvoiceId : `ota_${invoice.sourceId}`
      if (linkedInvoiceId === invoiceId) {
        transaction.update(onboardingRef, {
          invoiceSequence: FieldValue.delete(),
          financeInvoiceId: FieldValue.delete(),
          paymentStatus: 'not_invoiced',
          invoiceGeneratedAt: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
    }
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: actorEmail.trim().toLowerCase(),
      action: invoice.service === 'ota_onboarding' ? 'OTA_ONBOARDING_INVOICE_CANCEL' : 'REVENUE_INVOICE_CANCEL',
      targetId: invoiceId,
      details: `${invoice.service === 'ota_onboarding' ? 'OTA onboarding' : 'Revenue'} invoice ${invoice.invoiceNumber} cancelled.`,
      changes: { status: { from: 'pending', to: 'cancelled' } },
    })
  })

  requestAuditLogPrune()
  return mapDocToFinanceInvoice(await invoiceRef.get())
}

export async function syncOnboardingFinancePaymentMarker(invoice: FinanceInvoiceRecord): Promise<void> {
  if (invoice.service !== 'ota_onboarding' || invoice.status !== 'paid' || !invoice.sourceId) return
  const docRef = ensureDb().collection(COLLECTIONS.OTA_ONBOARDINGS).doc(invoice.sourceId)
  const snapshot = await docRef.get()
  if (!snapshot.exists) return
  const data = snapshot.data() || {}
  const platformCount = Array.isArray(data.platforms) ? data.platforms.length : 0
  const commercialTotal = (typeof data.ratePerPlatform === 'number' ? data.ratePerPlatform : 0) * platformCount
  const commercialNeedsSync = platformCount > 0 && Math.round(commercialTotal * 100) !== Math.round(invoice.amount * 100)
  if (data.financePaymentRecordedAt && !commercialNeedsSync) return
  await docRef.update({
    paymentStatus: 'complete',
    ...(!data.financePaymentRecordedAt ? { financePaymentRecordedAt: FieldValue.serverTimestamp() } : {}),
    ...(commercialNeedsSync ? { ratePerPlatform: invoice.amount / platformCount } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  })
}

export async function recordFinancePayment(invoiceId: string, input: { amount: number; paymentDate: string; method: PaymentMethod; reference: string; notes: string; recordedBy: string }) {
  const db = ensureDb()
  const invoiceRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(invoiceId)
  const paymentRef = db.collection(COLLECTIONS.FINANCE_PAYMENTS).doc(createDocumentId())
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(invoiceRef)
    if (!snapshot.exists) throw new Error('FINANCE_INVOICE_NOT_FOUND')
    const invoice = mapDocToFinanceInvoice(snapshot)
    if (invoice.status === 'cancelled' || invoice.status === 'paid' || invoice.balanceAmount <= 0) throw new Error('FINANCE_INVOICE_CLOSED')
    if (Math.round(input.amount * 100) !== Math.round(invoice.balanceAmount * 100)) throw new Error(`PAYMENT_MUST_MATCH_BALANCE:${invoice.balanceAmount}`)
    const paymentAmount = invoice.balanceAmount
    transaction.set(paymentRef, {
      invoiceId, service: invoice.service, invoiceNumber: invoice.invoiceNumber, amount: paymentAmount,
      paymentDate: input.paymentDate, method: input.method, reference: input.reference.trim(), notes: input.notes.trim(),
      recordedBy: input.recordedBy, createdAt: FieldValue.serverTimestamp(),
    })
    transaction.update(invoiceRef, {
      paidAmount: invoice.amount, status: 'paid', paidAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    if (invoice.service === 'ota_onboarding') {
      transaction.update(db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(invoice.sourceId), {
        paymentStatus: 'complete',
        paymentCompletedAt: FieldValue.serverTimestamp(),
        financePaymentRecordedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    }
    transaction.set(auditRef, { timestamp: FieldValue.serverTimestamp(), actorEmail: input.recordedBy.trim().toLowerCase(), action: 'INVOICE_PAYMENT_RECORD', targetId: invoiceId, details: `Payment of ${paymentAmount} recorded for ${invoice.invoiceNumber}.` })
  })

  requestAuditLogPrune()
  const [invoice, payment] = await Promise.all([invoiceRef.get(), paymentRef.get()])
  return { invoice: mapDocToFinanceInvoice(invoice), payment: mapDocToFinancePayment(payment) }
}

export async function correctFinancePayment(invoiceId: string, input: { amount: number; paymentDate: string; method: PaymentMethod; reference: string; notes: string; actorEmail: string }) {
  const correctedAmount = Math.round(input.amount * 100) / 100
  if (!Number.isFinite(correctedAmount) || correctedAmount < 0.01 || correctedAmount > 1_000_000_000) throw new Error('FINANCE_PAYMENT_INVALID_AMOUNT')
  const db = ensureDb()
  const invoiceRef = db.collection(COLLECTIONS.FINANCE_INVOICES).doc(invoiceId)
  const paymentQuery = db.collection(COLLECTIONS.FINANCE_PAYMENTS).where('invoiceId', '==', invoiceId).limit(1)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  let paymentId = ''

  await db.runTransaction(async (transaction) => {
    const invoiceSnapshot = await transaction.get(invoiceRef)
    if (!invoiceSnapshot.exists) throw new Error('FINANCE_INVOICE_NOT_FOUND')
    const invoice = mapDocToFinanceInvoice(invoiceSnapshot)
    if (invoice.status !== 'paid') throw new Error('FINANCE_PAYMENT_NOT_CONFIRMED')
    const paymentSnapshot = await transaction.get(paymentQuery)
    if (paymentSnapshot.empty) throw new Error('FINANCE_PAYMENT_NOT_FOUND')
    const paymentDocument = paymentSnapshot.docs[0]
    const onboardingRef = invoice.service === 'ota_onboarding' && invoice.sourceId
      ? db.collection(COLLECTIONS.OTA_ONBOARDINGS).doc(invoice.sourceId)
      : null
    const onboardingSnapshot = onboardingRef ? await transaction.get(onboardingRef) : null
    const previous = mapDocToFinancePayment(paymentDocument)
    paymentId = paymentDocument.id
    const changes: AuditLogRecord['changes'] = {}
    if (Math.round(previous.amount * 100) !== Math.round(correctedAmount * 100)) changes.paymentAmount = { from: previous.amount, to: correctedAmount }
    if (Math.round(invoice.amount * 100) !== Math.round(correctedAmount * 100)) changes.invoiceAmount = { from: invoice.amount, to: correctedAmount }
    if (previous.paymentDate !== input.paymentDate) changes.paymentDate = { from: previous.paymentDate, to: input.paymentDate }
    if (previous.method !== input.method) changes.method = { from: previous.method, to: input.method }
    if (previous.reference !== input.reference.trim()) changes.reference = { from: previous.reference, to: input.reference.trim() }
    if (previous.notes !== input.notes.trim()) changes.notes = { from: previous.notes, to: input.notes.trim() }
    if (!Object.keys(changes).length) throw new Error('FINANCE_PAYMENT_NO_CHANGES')

    transaction.update(paymentDocument.ref, {
      amount: correctedAmount,
      paymentDate: input.paymentDate,
      method: input.method,
      reference: input.reference.trim(),
      notes: input.notes.trim(),
      correctedBy: input.actorEmail.trim().toLowerCase(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.update(invoiceRef, {
      amount: correctedAmount,
      paidAmount: correctedAmount,
      status: 'paid',
      ...(invoice.otaSnapshot?.platforms.length ? { 'otaSnapshot.ratePerPlatform': correctedAmount / invoice.otaSnapshot.platforms.length } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    })
    if (onboardingRef && onboardingSnapshot?.exists) {
      const platforms = onboardingSnapshot.data()?.platforms
      const platformCount = Array.isArray(platforms) ? platforms.length : 0
      if (platformCount > 0) {
        transaction.update(onboardingRef, {
          ratePerPlatform: correctedAmount / platformCount,
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
    }
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: input.actorEmail.trim().toLowerCase(),
      action: 'INVOICE_PAYMENT_CORRECTION',
      targetId: paymentDocument.id,
      details: `Payment details corrected for ${invoice.invoiceNumber}.`,
      changes,
    })
  })

  if (!paymentId) throw new Error('FINANCE_PAYMENT_NOT_FOUND')
  requestAuditLogPrune()
  const [invoice, payment] = await Promise.all([
    invoiceRef.get(), db.collection(COLLECTIONS.FINANCE_PAYMENTS).doc(paymentId).get(),
  ])
  return { invoice: mapDocToFinanceInvoice(invoice), payment: mapDocToFinancePayment(payment) }
}

export async function getPropertyById(id: string): Promise<PropertyRecord | null> {
  const db = ensureDb()
  const snapshot = await db.collection(COLLECTIONS.PROPERTIES).doc(id).get()
  return snapshot.exists ? mapDocToProperty(snapshot) : null
}

const CONTRACT_SEQUENCE_START = 31

function formatContractNumber(sequence: number, dateValue?: string) {
  const date = dateValue ? new Date(dateValue.includes('T') ? dateValue : `${dateValue}T00:00:00Z`) : new Date()
  const validDate = Number.isNaN(date.valueOf()) ? new Date() : date
  const month = String(validDate.getUTCMonth() + 1).padStart(2, '0')
  const year = String(validDate.getUTCFullYear())
  return `PP-RMS-${month}-${year}-${String(sequence).padStart(4, '0')}`
}

export async function createProperty(input: PropertyInput): Promise<PropertyRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.PROPERTIES).doc(createDocumentId())
  const counterRef = db.collection(COLLECTIONS.SETTINGS).doc('contract-sequence')

  await db.runTransaction(async (transaction) => {
    const counter = await transaction.get(counterRef)
    const storedLastNumber = counter.data()?.lastNumber
    const lastNumber = Number.isInteger(storedLastNumber) ? Math.max(storedLastNumber, CONTRACT_SEQUENCE_START) : CONTRACT_SEQUENCE_START
    const nextNumber = lastNumber + 1

    transaction.set(counterRef, { lastNumber: nextNumber, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    transaction.set(docRef, {
      ...input,
      contractNumber: formatContractNumber(nextNumber, input.contractStartDate),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
  })

  const snapshot = await docRef.get()
  return mapDocToProperty(snapshot)
}

export async function updateProperty(id: string, updates: Partial<PropertyInput>): Promise<PropertyRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.PROPERTIES).doc(id)
  const existing = await docRef.get()
  if (!existing.exists) throw new Error('PROPERTY_NOT_FOUND')
  await docRef.update({ ...updates, updatedAt: FieldValue.serverTimestamp() })
  return mapDocToProperty(await docRef.get())
}

export async function getEncryptedPropertyCredentials(id: string): Promise<string> {
  const db = ensureDb()
  const snapshot = await db.collection(COLLECTIONS.PROPERTY_CREDENTIALS).doc(id).get()
  return typeof snapshot.data()?.payload === 'string' ? snapshot.data()!.payload : ''
}

export async function saveEncryptedPropertyCredentials(id: string, payload: string): Promise<void> {
  const db = ensureDb()
  const property = await db.collection(COLLECTIONS.PROPERTIES).doc(id).get()
  if (!property.exists) throw new Error('PROPERTY_NOT_FOUND')
  await db.collection(COLLECTIONS.PROPERTY_CREDENTIALS).doc(id).set({
    payload,
    updatedAt: FieldValue.serverTimestamp(),
  })
}

export async function deleteProperty(id: string): Promise<void> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.PROPERTIES).doc(id)
  const [existing, financeSnapshot] = await Promise.all([
    docRef.get(),
    db.collection(COLLECTIONS.FINANCE_INVOICES).where('sourceId', '==', id).limit(1).get(),
  ])
  if (!existing.exists) throw new Error('PROPERTY_NOT_FOUND')
  if (!financeSnapshot.empty) throw new Error('SOURCE_HAS_FINANCE_HISTORY')
  const batch = db.batch()
  batch.delete(docRef)
  batch.delete(db.collection(COLLECTIONS.PROPERTY_CREDENTIALS).doc(id))
  await batch.commit()
}

export async function listExpenses(staffEmail?: string) {
  if (!db) return []

  let query: Query = db.collection(COLLECTIONS.EXPENSES)
  if (staffEmail) {
    query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  }

  const snapshot = await query.get()
  return snapshot.docs.map(mapDocToExpense)
}

export function listExpensesPage(page: PaginationRequest, staffEmail?: string) {
  let query: Query = ensureDb().collection(COLLECTIONS.EXPENSES)
  if (staffEmail) query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  return paginateQuery(query, mapDocToExpense, page)
}

export async function createExpense(input: { staffEmail: string; staffName: string; title: string; city: string; expenseType: ExpenseRecord['expenseType']; customExpenseType?: string; description: string; amount: number; receiptName: string; receiptUrl?: string; submittedByRole?: 'admin' | 'staff'; status?: 'pending' | 'approved'; expenseDate: string }): Promise<ExpenseRecord> {
  const db = ensureDb()

  const docRef = db.collection(COLLECTIONS.EXPENSES).doc() // auto-generate ID

  const newExpenseData = {
    staffEmail: input.staffEmail.trim().toLowerCase(),
    staffName: input.staffName.trim(),
    title: input.title.trim(),
    city: input.city.trim(),
    expenseType: input.expenseType,
    customExpenseType: input.customExpenseType?.trim() || '',
    description: input.description.trim(),
    amount: roundCurrency(input.amount),
    notes: input.description.trim(),
    receiptName: input.receiptName.trim(),
    receiptUrl: input.receiptUrl || '',
    status: input.status || 'pending',
    submittedByRole: input.submittedByRole || 'staff',
    expenseDate: input.expenseDate,
    paymentStatus: 'unpaid',
    ...(input.status === 'approved' ? { approvedAt: FieldValue.serverTimestamp() } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }

  const batch = db.batch()
  batch.set(docRef, newExpenseData)
  // Receipt evidence uses a link/reference, not binary data, to keep Firestore storage low.
  if (input.receiptUrl) batch.set(db.collection(COLLECTIONS.EXPENSE_RECEIPTS).doc(docRef.id), { expenseId: docRef.id, staffEmail: input.staffEmail.trim().toLowerCase(), receiptName: input.receiptName.trim(), receiptUrl: input.receiptUrl, createdAt: FieldValue.serverTimestamp() })
  await batch.commit()
  const newDoc = await docRef.get()
  if (!newDoc.exists) {
    throw new Error('Failed to retrieve expense after creation.')
  }
  return mapDocToExpense(newDoc)
}

export async function correctExpense(
  id: string,
  input: {
    actorEmail: string
    staffName?: string
    expenseDate: string
    expenseType: ExpenseRecord['expenseType']
    customExpenseType: string
    city: string
    description: string
    amount: number
    receiptUrl: string
  },
): Promise<ExpenseRecord> {
  const db = ensureDb()
  const expenseRef = db.collection(COLLECTIONS.EXPENSES).doc(id)
  const receiptRef = db.collection(COLLECTIONS.EXPENSE_RECEIPTS).doc(id)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(expenseRef)
    if (!snapshot.exists) throw new Error('EXPENSE_NOT_FOUND')
    const existing = mapDocToExpense(snapshot)
    if (existing.paymentStatus === 'paid') throw new Error('EXPENSE_ALREADY_PAID')
    if (existing.submittedByRole === 'admin' && !input.staffName?.trim()) throw new Error('ADMIN_NAME_REQUIRED')
    const staffName = existing.submittedByRole === 'admin' ? input.staffName?.trim() || existing.staffName : existing.staffName
    const expenseLabel = input.expenseType === 'other'
      ? input.customExpenseType
      : input.expenseType.charAt(0).toUpperCase() + input.expenseType.slice(1)
    const corrected = {
      staffName,
      expenseDate: input.expenseDate,
      expenseType: input.expenseType,
      customExpenseType: input.expenseType === 'other' ? input.customExpenseType.trim() : '',
      title: `${expenseLabel} expense`,
      city: input.city.trim(),
      description: input.description.trim(),
      notes: input.description.trim(),
      amount: roundCurrency(input.amount),
      receiptName: input.receiptUrl ? 'External receipt link' : '',
      receiptUrl: input.receiptUrl,
    }
    const changes: AuditLogRecord['changes'] = {}
    const comparableExisting: Record<keyof typeof corrected, unknown> = {
      staffName: existing.staffName,
      expenseDate: existing.expenseDate,
      expenseType: existing.expenseType,
      customExpenseType: existing.customExpenseType,
      title: existing.title,
      city: existing.city,
      description: existing.description,
      notes: existing.notes,
      amount: existing.amount,
      receiptName: existing.receiptName,
      receiptUrl: existing.receiptUrl || '',
    }
    for (const key of Object.keys(corrected) as (keyof typeof corrected)[]) {
      if (comparableExisting[key] !== corrected[key]) {
        changes[key] = { from: comparableExisting[key], to: corrected[key] }
      }
    }
    if (!Object.keys(changes).length) throw new Error('EXPENSE_NO_CHANGES')

    transaction.update(expenseRef, { ...corrected, updatedAt: FieldValue.serverTimestamp() })
    if (input.receiptUrl) {
      transaction.set(receiptRef, {
        expenseId: id,
        staffEmail: existing.staffEmail,
        receiptName: 'External receipt link',
        receiptUrl: input.receiptUrl,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true })
    } else {
      transaction.delete(receiptRef)
    }
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: input.actorEmail.trim().toLowerCase(),
      action: 'EXPENSE_CORRECTION',
      targetId: id,
      details: `Admin corrected a ${existing.submittedByRole === 'admin' ? 'Admin' : 'Staff'} expense for ${existing.staffName || existing.staffEmail}.`,
      changes,
    })
  })

  requestAuditLogPrune()
  return mapDocToExpense(await expenseRef.get())
}

export async function deletePendingExpense(id: string, staffEmail: string) {
  const db = ensureDb()
  const expenseRef = db.collection(COLLECTIONS.EXPENSES).doc(id)
  const receiptRef = db.collection(COLLECTIONS.EXPENSE_RECEIPTS).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(expenseRef)
    if (!snapshot.exists) throw new Error('EXPENSE_NOT_FOUND')
    const data = snapshot.data() || {}
    if (String(data.staffEmail || '').trim().toLowerCase() !== staffEmail.trim().toLowerCase()) throw new Error('EXPENSE_NOT_FOUND')
    if (data.status === 'approved' || data.status === 'rejected') throw new Error('EXPENSE_NOT_PENDING')
    transaction.delete(expenseRef)
    transaction.delete(receiptRef)
  })
}

export async function deleteAdminExpense(id: string, adminEmail: string) {
  const db = ensureDb()
  const expenseRef = db.collection(COLLECTIONS.EXPENSES).doc(id)
  const receiptRef = db.collection(COLLECTIONS.EXPENSE_RECEIPTS).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(expenseRef)
    if (!snapshot.exists) throw new Error('EXPENSE_NOT_FOUND')
    const data = snapshot.data() || {}
    const belongsToAdmin = data.submittedByRole === 'admin' && String(data.staffEmail || '').trim().toLowerCase() === adminEmail.trim().toLowerCase()
    if (!belongsToAdmin) throw new Error('EXPENSE_NOT_FOUND')
    if (data.status === 'approved' || data.paymentStatus === 'paid') throw new Error('EXPENSE_DELETE_LOCKED')
    transaction.delete(expenseRef)
    transaction.delete(receiptRef)
  })
}

export async function updateExpenseStatus(id: string, status: 'approved' | 'rejected', decisionNote = ''): Promise<ExpenseRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.EXPENSES).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('EXPENSE_NOT_FOUND')
    if (snapshot.data()?.status !== 'pending') throw new Error('EXPENSE_DECISION_LOCKED')
    transaction.update(docRef, {
      status,
      decisionNote: decisionNote.trim(),
      approvedAt: status === 'approved' ? FieldValue.serverTimestamp() : null,
      rejectedAt: status === 'rejected' ? FieldValue.serverTimestamp() : null,
      updatedAt: FieldValue.serverTimestamp(),
    })
  })
  return mapDocToExpense(await docRef.get())
}

export async function markExpensePaid(id: string): Promise<ExpenseRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.EXPENSES).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('EXPENSE_NOT_FOUND')
    if (snapshot.data()?.status !== 'approved') throw new Error('EXPENSE_NOT_APPROVED')
    if (snapshot.data()?.paymentStatus === 'paid') return
    transaction.update(docRef, { paymentStatus: 'paid', paidAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() })
  })
  return mapDocToExpense(await docRef.get())
}

type WorkSessionDateRange = { from: string; to?: string }

export async function listWorkSessions(staffEmail?: string, dateRange?: WorkSessionDateRange): Promise<WorkSessionRecord[]> {
  if (!db) return []
  pruneOldWorkSessions().catch((error) => console.error('Failed to prune old work sessions:', error))
  let query: Query = db.collection(COLLECTIONS.WORK_SESSIONS)
  const fromDate = dateRange?.from || addUtcMonths(new Date(), -WORK_SESSION_RETENTION_MONTHS).toISOString().slice(0, 10)
  if (staffEmail) {
    query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  } else {
    query = query.where('workDate', '>=', fromDate)
    if (dateRange?.to) query = query.where('workDate', '<=', dateRange.to)
  }
  let snapshot
  try {
    const ranged = staffEmail ? query.where('workDate', '>=', fromDate) : query
    snapshot = await (staffEmail && dateRange?.to ? ranged.where('workDate', '<=', dateRange.to) : ranged).get()
  } catch (error) {
    // Keep existing deployments functional until the compound index is ready.
    if (!staffEmail || !isMissingIndexError(error)) throw error
    snapshot = await query.get()
  }
  return snapshot.docs
    .map(mapDocToWorkSession)
    .filter((session) => session.workDate >= fromDate && (!dateRange?.to || session.workDate <= dateRange.to))
    .sort((a, b) => (b.startedAt || b.createdAt || '').localeCompare(a.startedAt || a.createdAt || ''))
}

export async function listWorkSessionsPage(page: PaginationRequest, staffEmail?: string) {
  pruneOldWorkSessions().catch((error) => console.error('Failed to prune old work sessions:', error))
  let query: Query = ensureDb().collection(COLLECTIONS.WORK_SESSIONS)
  if (staffEmail) query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  return paginateQuery(query, mapDocToWorkSession, page)
}

export async function listRecentWorkSessionsPage(page: number, limit: number) {
  const db = ensureDb()
  pruneOldWorkSessions().catch((error) => console.error('Failed to prune old work sessions:', error))
  const cutoffDate = addUtcMonths(new Date(), -WORK_SESSION_RETENTION_MONTHS).toISOString().slice(0, 10)
  const retained = db.collection(COLLECTIONS.WORK_SESSIONS).where('workDate', '>=', cutoffDate)
  const offset = Math.max(0, (page - 1) * limit)
  const [snapshot, countSnapshot] = await Promise.all([
    retained.orderBy('workDate', 'desc').offset(offset).limit(limit).get(),
    retained.count().get(),
  ])
  return {
    items: snapshot.docs.map(mapDocToWorkSession),
    total: countSnapshot.data().count,
  }
}

function addUtcMonths(date: Date, months: number) {
  const result = new Date(date)
  const originalDay = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const daysInTargetMonth = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(originalDay, daysInTargetMonth))
  return result
}

export async function pruneOldWorkSessions() {
  if (!db) return 0
  const now = Date.now()
  if (workSessionPrunePromise) return workSessionPrunePromise
  if (now - lastWorkSessionPruneAt < WORK_SESSION_PRUNE_INTERVAL_MS) return 0

  workSessionPrunePromise = (async () => {
    const cutoffDate = addUtcMonths(new Date(now), -WORK_SESSION_RETENTION_MONTHS).toISOString().slice(0, 10)
    let deleted = 0
    let snapshot = await db.collection(COLLECTIONS.WORK_SESSIONS).where('workDate', '<', cutoffDate).limit(400).get()

    while (!snapshot.empty) {
      const batch = db.batch()
      snapshot.docs.forEach((doc) => batch.delete(doc.ref))
      await batch.commit()
      deleted += snapshot.size
      snapshot = await db.collection(COLLECTIONS.WORK_SESSIONS).where('workDate', '<', cutoffDate).limit(400).get()
    }

    lastWorkSessionPruneAt = Date.now()
    return deleted
  })()

  try {
    return await workSessionPrunePromise
  } finally {
    workSessionPrunePromise = null
  }
}

function workSessionDocumentId(staffEmail: string, workDate: string) {
  return `work_${crypto.createHash('sha256').update(`${staffEmail.trim().toLowerCase()}:${workDate}`).digest('hex').slice(0, 32)}`
}

export async function startWorkSession(staffEmail: string, workDate: string): Promise<WorkSessionRecord> {
  const db = ensureDb()
  const normalizedEmail = staffEmail.trim().toLowerCase()
  const docRef = db.collection(COLLECTIONS.WORK_SESSIONS).doc(workSessionDocumentId(normalizedEmail, workDate))
  const now = Timestamp.now()
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (snapshot.exists) {
      if (snapshot.data()?.status === 'active') throw new Error('WORK_SESSION_ALREADY_ACTIVE')
      throw new Error('WORK_SESSION_ALREADY_COMPLETED')
    }
    transaction.set(docRef, {
      staffEmail: normalizedEmail,
      workDate,
      startedAt: now,
      durationMinutes: 0,
      notes: '',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    })
  })
  return mapDocToWorkSession(await docRef.get())
}

export async function endWorkSession(id: string, staffEmail: string, notes: string): Promise<WorkSessionRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.WORK_SESSIONS).doc(id)
  const normalizedEmail = staffEmail.trim().toLowerCase()
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists || snapshot.data()?.staffEmail !== normalizedEmail) throw new Error('WORK_SESSION_NOT_FOUND')
    if (snapshot.data()?.status !== 'active') throw new Error('WORK_SESSION_ALREADY_COMPLETED')
    const startedAt = snapshot.data()?.startedAt
    if (!(startedAt instanceof Timestamp)) throw new Error('WORK_SESSION_INVALID_START')
    const endedAt = Timestamp.now()
    const durationMinutes = Math.max(1, Math.round((endedAt.toMillis() - startedAt.toMillis()) / 60_000))
    transaction.update(docRef, {
      endedAt,
      durationMinutes,
      notes: notes.trim(),
      status: 'completed',
      updatedAt: endedAt,
    })
  })
  return mapDocToWorkSession(await docRef.get())
}

export async function correctWorkSessionTimes(
  id: string,
  input: { startedAt: Date; endedAt?: Date; actorEmail: string },
): Promise<{ previous: WorkSessionRecord; session: WorkSessionRecord }> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.WORK_SESSIONS).doc(id)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  let previous: WorkSessionRecord | null = null

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('WORK_SESSION_NOT_FOUND')

    previous = mapDocToWorkSession(snapshot)
    const correctedStartedAt = input.startedAt.toISOString()
    const correctedEndedAt = input.endedAt?.toISOString()
    const changes: AuditLogRecord['changes'] = {}
    if (previous.startedAt !== correctedStartedAt) changes.startedAt = { from: previous.startedAt, to: correctedStartedAt }
    if ((previous.endedAt || null) !== (correctedEndedAt || null)) changes.endedAt = { from: previous.endedAt || null, to: correctedEndedAt || null }
    if (!Object.keys(changes).length) throw new Error('WORK_SESSION_NO_CHANGES')

    const startedAt = Timestamp.fromDate(input.startedAt)
    const endedAt = input.endedAt ? Timestamp.fromDate(input.endedAt) : null
    const durationMinutes = endedAt
      ? Math.max(1, Math.round((endedAt.toMillis() - startedAt.toMillis()) / 60_000))
      : 0

    transaction.update(docRef, {
      startedAt,
      endedAt,
      durationMinutes,
      status: endedAt ? 'completed' : 'active',
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: input.actorEmail.trim().toLowerCase(),
      action: 'WORK_SESSION_TIME_CORRECTION',
      targetId: id,
      details: `Admin corrected work-session times for ${previous.staffEmail} on ${previous.workDate}.`,
      changes,
    })
  })

  if (!previous) throw new Error('WORK_SESSION_NOT_FOUND')
  requestAuditLogPrune()
  return { previous, session: mapDocToWorkSession(await docRef.get()) }
}

export async function deleteCompletedWorkSession(id: string, actorEmail: string): Promise<WorkSessionRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.WORK_SESSIONS).doc(id)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  let deletedSession: WorkSessionRecord | null = null

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('WORK_SESSION_NOT_FOUND')
    const session = mapDocToWorkSession(snapshot)
    if (session.status !== 'completed') throw new Error('WORK_SESSION_NOT_COMPLETED')
    deletedSession = session

    transaction.delete(docRef)
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: actorEmail.trim().toLowerCase(),
      action: 'WORK_SESSION_DELETE',
      targetId: id,
      details: `Admin deleted the completed work session for ${session.staffEmail} on ${session.workDate}.`,
      changes: {
        status: { from: 'completed', to: 'deleted' },
        workDate: { from: session.workDate, to: null },
        durationMinutes: { from: session.durationMinutes, to: null },
      },
    })
  })

  if (!deletedSession) throw new Error('WORK_SESSION_NOT_FOUND')
  requestAuditLogPrune()
  return deletedSession
}

export type LeaveRequestRecord = {
  id: string
  staffEmail: string
  startDate: string
  endDate: string
  leaveType: HistoricalLeaveType
  durationDays: number
  durationType: LeaveDurationType
  halfDayPeriod?: HalfDayPeriod
  payrollTreatment: LeavePayrollTreatment
  reason: string
  status: 'pending' | 'approved' | 'rejected'
  decisionNote?: string
  createdAt?: string
}

export async function completeStaffOnboarding(staffId: string, input: { passwordHash: string; phone: string; address: string; details: string; emergencyContactName: string; emergencyContactPhone: string }): Promise<StaffRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.STAFF).doc(staffId)
  await docRef.update({
    passwordHash: input.passwordHash,
    phone: input.phone.trim(),
    address: input.address.trim(),
    details: input.details.trim(),
    emergencyContactName: input.emergencyContactName.trim(),
    emergencyContactPhone: input.emergencyContactPhone.trim(),
    mustChangePassword: false,
    sessionVersion: FieldValue.increment(1),
    updatedAt: FieldValue.serverTimestamp(),
  })
  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) throw new Error('Document not found after update.')
  return mapDocToStaff(updatedDoc)
}

const EXPENSE_SETTINGS_CACHE_MS = 30_000
let expenseSettingsCache: { value: ExpenseFieldSettings; expiresAt: number } | null = null

export async function getExpenseFieldSettings(): Promise<ExpenseFieldSettings> {
  if (!db) return defaultExpenseFieldSettings
  if (expenseSettingsCache && expenseSettingsCache.expiresAt > Date.now()) return expenseSettingsCache.value
  const snapshot = await db.collection(COLLECTIONS.SETTINGS).doc('expense-fields').get()
  if (!snapshot.exists) {
    expenseSettingsCache = { value: defaultExpenseFieldSettings, expiresAt: Date.now() + EXPENSE_SETTINGS_CACHE_MS }
    return defaultExpenseFieldSettings
  }
  const data = snapshot.data() || {}
  const settings = {
    cityRequired: typeof data.cityRequired === 'boolean' ? data.cityRequired : defaultExpenseFieldSettings.cityRequired,
    descriptionRequired: typeof data.descriptionRequired === 'boolean' ? data.descriptionRequired : defaultExpenseFieldSettings.descriptionRequired,
    receiptRequired: typeof data.receiptRequired === 'boolean' ? data.receiptRequired : defaultExpenseFieldSettings.receiptRequired,
  }
  expenseSettingsCache = { value: settings, expiresAt: Date.now() + EXPENSE_SETTINGS_CACHE_MS }
  return settings
}

export async function saveExpenseFieldSettings(input: ExpenseFieldSettings): Promise<ExpenseFieldSettings> {
  const db = ensureDb()
  await db.collection(COLLECTIONS.SETTINGS).doc('expense-fields').set({ ...input, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  expenseSettingsCache = { value: input, expiresAt: Date.now() + EXPENSE_SETTINGS_CACHE_MS }
  return input
}

export async function getSecuritySettings(): Promise<SecuritySettings> {
  if (!db) return defaultSecuritySettings
  const snapshot = await db.collection(COLLECTIONS.SETTINGS).doc('security').get()
  if (!snapshot.exists) return defaultSecuritySettings
  const data = snapshot.data() || {}
  return {
    sessionHours: [1, 4, 8, 12, 24].includes(data.sessionHours) ? data.sessionHours as SecuritySettings['sessionHours'] : 24,
    minPasswordLength: typeof data.minPasswordLength === 'number' ? Math.min(64, Math.max(12, data.minPasswordLength)) : 12,
    requireUppercase: data.requireUppercase === true,
    requireNumber: data.requireNumber === true,
  }
}

export async function saveSecuritySettings(input: SecuritySettings): Promise<SecuritySettings> {
  const db = ensureDb()
  await db.collection(COLLECTIONS.SETTINGS).doc('security').set({ ...input, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return input
}

export async function listSalaries() {
  if (!db) return []
  const snapshot = await db.collection(COLLECTIONS.SALARIES).get()
  return snapshot.docs.map(mapDocToSalary)
}

export function listSalariesPage(page: PaginationRequest) {
  return paginateQuery(ensureDb().collection(COLLECTIONS.SALARIES), mapDocToSalary, page)
}

export async function saveSalary(staffId: string, input: { staffEmail: string; baseSalary: number; notes: string; effectiveFromMonth: string }): Promise<SalaryRecord> {
  const db = ensureDb()

  const docRef = db.collection(COLLECTIONS.SALARIES).doc(staffId)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    const existing = mapDocToSalary(snapshot)
    const history = [
      ...(existing.history.length
        ? existing.history
        : [{ baseSalary: existing.baseSalary || input.baseSalary, effectiveFromMonth: PAYROLL_START_MONTH }]
      ).filter((entry) => entry.effectiveFromMonth !== input.effectiveFromMonth),
      { baseSalary: input.baseSalary, effectiveFromMonth: input.effectiveFromMonth },
    ].sort((a, b) => a.effectiveFromMonth.localeCompare(b.effectiveFromMonth))
    transaction.set(docRef, {
      staffEmail: input.staffEmail.trim().toLowerCase(),
      baseSalary: input.baseSalary,
      history,
      notes: input.notes.trim(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true })
  })

  const updatedDoc = await docRef.get()
  if (!updatedDoc.exists) {
    throw new Error('Document not found after update.')
  }
  return mapDocToSalary(updatedDoc)
}

export async function listPayrollRecords(month: string): Promise<PayrollRecord[]> {
  if (!db) return []
  const [snapshot, activeStaffSnapshot] = await Promise.all([
    db.collection(COLLECTIONS.PAYROLL).where('month', '==', month).get(),
    db.collection(COLLECTIONS.STAFF).where('active', '==', true).select('activatedAt', 'employeeId').get(),
  ])
  const monthEndDate = payrollMonthEndDate(month)
  const currentEmployeeIds = new Map(activeStaffSnapshot.docs.map((document) => [document.id, document.data()?.employeeId]))
  const activeStaffIds = new Set(activeStaffSnapshot.docs.flatMap((document) => {
    const activatedAt = mapTimestamp(document.data()?.activatedAt)
    if (!activatedAt) return [document.id]
    const activationDate = todayInTimeZone('Asia/Kolkata', new Date(activatedAt))
    return activationDate <= monthEndDate ? [document.id] : []
  }))
  return snapshot.docs
    .map(mapDocToPayroll)
    .filter((record) => activeStaffIds.has(record.staffId))
    .map((record) => {
      const currentEmployeeId = currentEmployeeIds.get(record.staffId)
      return { ...record, currentEmployeeId: typeof currentEmployeeId === 'string' && currentEmployeeId.trim() ? currentEmployeeId : record.employeeId }
    })
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName))
}

export async function generatePayrollRecords(month: string, actorEmail: string): Promise<PayrollRecord[]> {
  const db = ensureDb()
  const monthStartDate = `${month}-01`
  const monthEndDate = payrollMonthEndDate(month)
  const [staff, salaries, workSessions, leaves, priorPayrollSnapshot] = await Promise.all([
    listStaffAccounts(),
    listSalaries(),
    listWorkSessions(undefined, { from: monthStartDate, to: monthEndDate }),
    listApprovedLeaveRequests(),
    db.collection(COLLECTIONS.PAYROLL).where('month', '<', month).get(),
  ])
  const activeStaff = staff.filter((employee) => {
    if (!employee.active || !employee.activatedAt) return employee.active
    return todayInTimeZone('Asia/Kolkata', new Date(employee.activatedAt)) <= monthEndDate
  })
  const salaryByStaffId = new Map(salaries.map((salary) => [salary.id, salary]))
  const salaryByEmail = new Map(salaries.map((salary) => [salary.staffEmail, salary]))
  const normalizedActor = actorEmail.trim().toLowerCase()
  const latestPriorPayrollByStaff = new Map<string, PayrollRecord>()
  const completedDatesByEmail = new Map<string, string[]>()
  for (const session of workSessions) {
    if (session.status !== 'completed') continue
    const dates = completedDatesByEmail.get(session.staffEmail) || []
    dates.push(session.workDate)
    completedDatesByEmail.set(session.staffEmail, dates)
  }
  const leavesByEmail = new Map<string, LeaveRequestRecord[]>()
  for (const leave of leaves) {
    if (leave.status !== 'approved') continue
    const employeeLeaves = leavesByEmail.get(leave.staffEmail) || []
    employeeLeaves.push(leave)
    leavesByEmail.set(leave.staffEmail, employeeLeaves)
  }
  priorPayrollSnapshot.docs.map(mapDocToPayroll).filter((record) => record.month >= PAYROLL_START_MONTH).forEach((record) => {
    const existing = latestPriorPayrollByStaff.get(record.staffId)
    if (!existing || record.month > existing.month) latestPriorPayrollByStaff.set(record.staffId, record)
  })

  await Promise.all(activeStaff.map(async (employee) => {
    const docRef = db.collection(COLLECTIONS.PAYROLL).doc(`${month}_${employee.id}`)
    const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
    const salary = salaryByStaffId.get(employee.id) || salaryByEmail.get(employee.email)
    const effectiveSalary = salary?.history
      .filter((entry) => entry.effectiveFromMonth <= month)
      .at(-1)?.baseSalary
    const monthlySalary = effectiveSalary ?? salary?.baseSalary ?? (employee.annualCtc || 0) / 12
    const employmentStartDate = employee.activatedAt
      ? todayInTimeZone('Asia/Kolkata', new Date(employee.activatedAt))
      : monthStartDate
    const priorPayroll = latestPriorPayrollByStaff.get(employee.id)
    const openingCasualLeaveBalance = priorPayroll && priorPayroll.month >= employmentStartDate.slice(0, 7)
      ? priorPayroll.closingCasualLeaveBalance
      : 0
    const calculationThroughDate = month === currentPayrollMonth() ? todayInTimeZone('Asia/Kolkata') : payrollMonthEndDate(month)
    const missingAttendanceThroughDate = month === currentPayrollMonth()
      ? new Date(Date.parse(`${calculationThroughDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
      : calculationThroughDate
    const calculateSnapshot = (existingPayroll: PayrollRecord | null) => {
      const calculation = calculatePayroll({
        month,
        monthlySalary,
        employmentStartDate,
        openingCasualLeaveBalance,
        calculationThroughDate,
        missingAttendanceThroughDate,
        completedWorkDates: completedDatesByEmail.get(employee.email) || [],
        approvedLeaves: (leavesByEmail.get(employee.email) || [])
          .map((leave) => ({ id: leave.id, startDate: leave.startDate, endDate: leave.endDate, durationType: leave.durationType, payrollTreatment: leave.payrollTreatment })),
        missingAttendanceDecisions: existingPayroll?.missingAttendanceDecisions,
      })
      const sourceFingerprint = crypto.createHash('sha256').update(JSON.stringify({
        employee: {
          employeeId: employee.employeeId || employee.id,
          name: employee.name,
          email: employee.email,
          role: employee.role || '',
          department: employee.department || '',
        },
        month,
        monthlySalary,
        employmentStartDate,
        calculationThroughDate,
        completedThroughDate: missingAttendanceThroughDate,
        calculation,
      })).digest('hex')
      return { calculation, sourceFingerprint }
    }
    const generatedAt = new Date().toISOString()

    await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(docRef)
      const existingPayroll = existing.exists ? mapDocToPayroll(existing) : null
      // Recompute on each retry from the decision state read in this transaction.
      // A refresh must never restore decisions from an earlier collection read.
      const { calculation, sourceFingerprint } = calculateSnapshot(existingPayroll)
      if (existingPayroll?.sourceFingerprint === sourceFingerprint) return
      const snapshotData = {
        month,
        employeeId: employee.employeeId || employee.id,
        staffId: employee.id,
        employeeName: employee.name,
        staffEmail: employee.email,
        designation: employee.role || '',
        department: employee.department || '',
        monthlySalary,
        annualCtc: monthlySalary * 12,
        employmentStartDate,
        ...calculation,
        calculationThroughDate,
        completedThroughDate: missingAttendanceThroughDate,
        sourceFingerprint,
        refreshedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }
      if (existing.exists) {
        transaction.update(docRef, snapshotData)
      } else {
        transaction.create(docRef, {
        ...snapshotData,
        status: 'draft',
        snapshotVersion: 1,
        statusHistory: [{ from: null, to: 'draft', actorEmail: normalizedActor, at: generatedAt }],
        generatedAt: FieldValue.serverTimestamp(),
        generatedBy: normalizedActor,
        })
      }
      transaction.set(auditRef, {
        timestamp: FieldValue.serverTimestamp(),
        actorEmail: normalizedActor,
        action: existing.exists ? 'PAYROLL_REFRESH' : 'PAYROLL_GENERATE',
        targetId: docRef.id,
        details: `${existing.exists ? 'Refreshed' : 'Generated'} ${month} payroll snapshot for ${employee.name} (${employee.employeeId || employee.email}) through ${calculationThroughDate}.`,
      })
    })
  }))

  requestAuditLogPrune()
  return listPayrollRecords(month)
}

function missingAttendancePayrollUpdates(payroll: PayrollRecord, decisions: PayrollRecord['missingAttendanceDecisions']) {
  const missingAttendanceLopDays = payroll.missingAttendanceDates
    .filter((missingDate) => decisions[missingDate] === 'lop')
    .reduce((total, missingDate) => total + (payroll.missingAttendanceUnits[missingDate] || 1), 0)
  const leaveLopDays = Object.values(payroll.approvedLeaveLopUnits).reduce((total, unit) => total + unit, 0)
  const lopDays = leaveLopDays + missingAttendanceLopDays
  const lopDeduction = payroll.totalCalendarDays
    ? Math.round((payroll.monthlySalary / payroll.totalCalendarDays) * lopDays + Number.EPSILON)
    : 0
  const netSalary = Math.round(Math.max(0, payroll.grossSalary - lopDeduction) + Number.EPSILON)
  return {
    missingAttendanceDecisions: decisions,
    missingAttendanceLopDays,
    lopDays,
    payableDays: payroll.totalWorkingDays - lopDays,
    lopDeduction,
    netSalary,
    updatedAt: FieldValue.serverTimestamp(),
  }
}

export async function decideMissingAttendance(id: string, date: string, decision: MissingAttendanceDecision, actorEmail: string): Promise<PayrollRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.PAYROLL).doc(id)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  const normalizedActor = actorEmail.trim().toLowerCase()

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('PAYROLL_NOT_FOUND')
    const payroll = mapDocToPayroll(snapshot)
    if (!payroll.missingAttendanceDates.includes(date)) throw new Error('MISSING_ATTENDANCE_DATE_NOT_FOUND')

    const previousDecision = payroll.missingAttendanceDecisions[date]
    if (previousDecision) throw new Error('MISSING_ATTENDANCE_ALREADY_DECIDED')
    const decisions = { ...payroll.missingAttendanceDecisions, [date]: decision }
    transaction.update(docRef, missingAttendancePayrollUpdates(payroll, decisions))
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: normalizedActor,
      action: 'PAYROLL_MISSING_ATTENDANCE_DECISION',
      targetId: id,
      details: `${date} missing attendance for ${payroll.employeeName} marked as ${decision === 'lop' ? 'LOP' : 'ignored'}.`,
      changes: { [`missingAttendanceDecisions.${date}`]: { from: previousDecision || null, to: decision } },
    })
  })

  requestAuditLogPrune()
  return mapDocToPayroll(await docRef.get())
}

export async function revertMissingAttendanceDecision(id: string, date: string, actorEmail: string): Promise<PayrollRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.PAYROLL).doc(id)
  const auditRef = db.collection(COLLECTIONS.AUDIT_LOG).doc()
  const normalizedActor = actorEmail.trim().toLowerCase()

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('PAYROLL_NOT_FOUND')
    const payroll = mapDocToPayroll(snapshot)
    if (!payroll.missingAttendanceDates.includes(date)) throw new Error('MISSING_ATTENDANCE_DATE_NOT_FOUND')
    const previousDecision = payroll.missingAttendanceDecisions[date]
    if (!previousDecision) throw new Error('MISSING_ATTENDANCE_NOT_DECIDED')

    const decisions = { ...payroll.missingAttendanceDecisions }
    delete decisions[date]
    transaction.update(docRef, missingAttendancePayrollUpdates(payroll, decisions))
    transaction.set(auditRef, {
      timestamp: FieldValue.serverTimestamp(),
      actorEmail: normalizedActor,
      action: 'PAYROLL_MISSING_ATTENDANCE_REVERT',
      targetId: id,
      details: `${date} missing-attendance decision for ${payroll.employeeName} reverted to pending.`,
      changes: { [`missingAttendanceDecisions.${date}`]: { from: previousDecision, to: null } },
    })
  })

  requestAuditLogPrune()
  return mapDocToPayroll(await docRef.get())
}

export type ExpenseFieldSettings = {
  cityRequired: boolean
  descriptionRequired: boolean
  receiptRequired: boolean
}

export type SecuritySettings = {
  sessionHours: 1 | 4 | 8 | 12 | 24
  minPasswordLength: number
  requireUppercase: boolean
  requireNumber: boolean
}

const defaultExpenseFieldSettings: ExpenseFieldSettings = { cityRequired: true, descriptionRequired: true, receiptRequired: true }
const defaultSecuritySettings: SecuritySettings = { sessionHours: 12, minPasswordLength: 12, requireUppercase: false, requireNumber: false }

async function deleteAuditLogSnapshot(snapshot: FirebaseFirestore.QuerySnapshot) {
  if (!db || snapshot.empty) return 0

  const batch = db.batch()
  snapshot.docs.forEach((doc) => batch.delete(doc.ref))
  await batch.commit()
  return snapshot.size
}

export async function pruneOldAuditLogs(retentionDays = AUDIT_LOG_RETENTION_DAYS) {
  if (!db) return 0

  const cutoff = Timestamp.fromDate(new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000))
  const snapshot = await db
    .collection(COLLECTIONS.AUDIT_LOG)
    .where('timestamp', '<', cutoff)
    .limit(400)
    .get()

  return deleteAuditLogSnapshot(snapshot)
}

export async function clearAuditLogs() {
  if (!db) return 0

  let deleted = 0
  let snapshot = await db.collection(COLLECTIONS.AUDIT_LOG).limit(400).get()

  while (!snapshot.empty) {
    deleted += await deleteAuditLogSnapshot(snapshot)
    snapshot = await db.collection(COLLECTIONS.AUDIT_LOG).limit(400).get()
  }

  return deleted
}

function mapDocToAuditLog(doc: DocumentSnapshot): AuditLogRecord {
  const data = doc.data() || {}
  return {
    id: doc.id,
    timestamp: mapTimestamp(data.timestamp) || '',
    actorEmail: typeof data.actorEmail === 'string' ? data.actorEmail : '',
    action: typeof data.action === 'string' ? data.action : '',
    targetId: typeof data.targetId === 'string' ? data.targetId : '',
    details: typeof data.details === 'string' ? data.details : '',
    changes: data.changes && typeof data.changes === 'object' ? data.changes : undefined,
  }
}

export async function listAuditLogsPage(input: { cursor?: string; limit?: number }): Promise<PageResult<AuditLogRecord>> {
  if (!db) return { items: [], nextCursor: null }

  const limit = Math.min(25, Math.max(1, Math.trunc(input.limit || 10)))
  let query = db.collection(COLLECTIONS.AUDIT_LOG)
    .orderBy('timestamp', 'desc')
    .orderBy(FieldPath.documentId(), 'desc')

  if (input.cursor) {
    const match = /^(\d{1,16})_(.+)$/.exec(input.cursor)
    if (!match) throw new Error('INVALID_AUDIT_CURSOR')
    const millis = Number(match[1])
    const documentId = match[2]
    if (!Number.isSafeInteger(millis) || millis < 0 || millis > 253_402_300_799_999 || !documentId || documentId.length > 150 || documentId.includes('/')) {
      throw new Error('INVALID_AUDIT_CURSOR')
    }
    query = query.startAfter(Timestamp.fromMillis(millis), documentId)
  }

  const snapshot = await query.limit(limit + 1).get()
  const hasMore = snapshot.docs.length > limit
  const documents = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs
  const lastDocument = documents.at(-1)
  const lastTimestamp = lastDocument?.data()?.timestamp
  const nextCursor = hasMore && lastDocument && lastTimestamp instanceof Timestamp
    ? `${lastTimestamp.toMillis()}_${lastDocument.id}`
    : null

  return { items: documents.map(mapDocToAuditLog), nextCursor }
}

function requestAuditLogPrune() {
  const now = Date.now()
  if (auditLogPrunePromise || now - lastAuditLogPruneAt < AUDIT_LOG_PRUNE_INTERVAL_MS) return
  lastAuditLogPruneAt = now
  auditLogPrunePromise = pruneOldAuditLogs()
    .catch((error) => {
      console.error('Failed to prune old audit logs:', error)
      return 0
    })
    .finally(() => {
      auditLogPrunePromise = null
    })
}

export async function logAdminAction(input: {
  actorEmail: string
  action: string
  targetId: string
  details: string
  changes?: AuditLogRecord['changes']
}) {
  if (!db) {
    console.warn('AUDIT LOG: Firestore not configured, skipping log.')
    return
  }

  const id = createDocumentId()
  const docRef = db.collection(COLLECTIONS.AUDIT_LOG).doc(id)

  const logData: Omit<AuditLogRecord, 'id' | 'timestamp'> & { timestamp: FieldValue } = {
    timestamp: FieldValue.serverTimestamp(),
    actorEmail: input.actorEmail,
    action: input.action,
    targetId: input.targetId,
    details: input.details,
  }

  if (input.changes && Object.keys(input.changes).length > 0) {
    logData.changes = input.changes
  }

  try {
    await docRef.set(logData)
    requestAuditLogPrune()
  } catch (error) {
    // Log an error but don't throw, as the primary action succeeded.
    console.error('Failed to write to audit log:', error)
  }
}

export async function listLeaveRequests(staffEmail?: string): Promise<LeaveRequestRecord[]> {
  if (!db) return []
  let query: Query = db.collection(COLLECTIONS.LEAVE_REQUESTS)
  if (staffEmail) query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  const snapshot = await query.get()
  return snapshot.docs.map(mapDocToLeaveRequest)
}

async function listApprovedLeaveRequests(): Promise<LeaveRequestRecord[]> {
  if (!db) return []
  const snapshot = await db.collection(COLLECTIONS.LEAVE_REQUESTS).where('status', '==', 'approved').get()
  return snapshot.docs.map(mapDocToLeaveRequest)
}

function mapDocToLeaveRequest(doc: DocumentSnapshot): LeaveRequestRecord {
  const data = doc.data() || {}
  const startDate = typeof data.startDate === 'string' ? data.startDate : ''
  const endDate = typeof data.endDate === 'string' ? data.endDate : ''
  const durationType: LeaveDurationType = data.durationType === 'half_day' && startDate === endDate && startDate >= '2026-09-01' ? 'half_day' : 'full_day'
  return {
    id: doc.id,
    staffEmail: data.staffEmail || '',
    startDate,
    endDate,
    leaveType: data.leaveType === 'general' || data.leaveType === 'sick' || data.leaveType === 'flexi' ? data.leaveType : 'legacy',
    durationDays: durationType === 'half_day' ? 0.5 : countNonSundayDaysInclusive(startDate, endDate),
    durationType,
    halfDayPeriod: durationType === 'half_day' ? (data.halfDayPeriod === 'second_half' ? 'second_half' : 'first_half') : undefined,
    payrollTreatment: data.payrollTreatment === 'cl' || data.payrollTreatment === 'lop' ? data.payrollTreatment : 'auto',
    reason: data.reason || '',
    status: data.status === 'approved' || data.status === 'rejected' ? data.status : 'pending',
    decisionNote: data.decisionNote || '',
    createdAt: mapTimestamp(data.createdAt),
  }
}

export function listLeaveRequestsPage(page: PaginationRequest, staffEmail?: string) {
  let query: Query = ensureDb().collection(COLLECTIONS.LEAVE_REQUESTS)
  if (staffEmail) query = query.where('staffEmail', '==', staffEmail.trim().toLowerCase())
  return paginateQuery(query, mapDocToLeaveRequest, page)
}

export async function createLeaveRequest(input: { staffEmail: string; startDate: string; endDate: string; reason: string; durationType: LeaveDurationType; halfDayPeriod?: HalfDayPeriod }) {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.LEAVE_REQUESTS).doc()
  const staffEmail = input.staffEmail.trim().toLowerCase()
  const durationDays = input.durationType === 'half_day' ? 0.5 : countNonSundayDaysInclusive(input.startDate, input.endDate)
  const batch = db.batch()
  batch.set(docRef, {
    staffEmail,
    startDate: input.startDate,
    endDate: input.endDate,
    leaveType: 'general',
    reason: input.reason.trim(),
    durationDays,
    durationType: input.durationType,
    ...(input.durationType === 'half_day' ? { halfDayPeriod: input.halfDayPeriod || 'first_half' } : {}),
    payrollTreatment: 'auto',
    status: 'pending',
    createdAt: FieldValue.serverTimestamp(),
  })
  // Leave and alert are committed together: neither can be saved on its own.
  batch.set(db.collection(COLLECTIONS.ADMIN_NOTIFICATIONS).doc(docRef.id), {
    type: 'leave_submitted', leaveId: docRef.id, staffEmail,
    startDate: input.startDate, endDate: input.endDate, durationDays,
    createdAt: FieldValue.serverTimestamp(),
  })
  await batch.commit()
  return mapDocToLeaveRequest(await docRef.get())
}

type NotificationPosition = { id: string; createdAt: Timestamp }

function notificationPosition(value: unknown): NotificationPosition | null {
  if (!value || typeof value !== 'object') return null
  const position = value as Partial<NotificationPosition>
  return typeof position.id === 'string' && position.createdAt instanceof Timestamp
    ? { id: position.id, createdAt: position.createdAt } : null
}

function compareNotificationPositions(a: NotificationPosition, b: NotificationPosition) {
  return a.createdAt.seconds - b.createdAt.seconds || a.createdAt.nanoseconds - b.createdAt.nanoseconds || (a.id > b.id ? 1 : a.id < b.id ? -1 : 0)
}

function newestNotificationPosition(a: NotificationPosition | null, b: NotificationPosition | null) {
  if (!a) return b
  if (!b) return a
  return compareNotificationPositions(a, b) >= 0 ? a : b
}

function adminNotificationStateRef(adminEmail: string) {
  const id = crypto.createHash('sha256').update(adminEmail.trim().toLowerCase()).digest('hex')
  return ensureDb().collection(COLLECTIONS.ADMIN_NOTIFICATION_STATE).doc(id)
}

async function adminNotificationQueries(adminEmail: string) {
  const db = ensureDb()
  const state = (await adminNotificationStateRef(adminEmail).get()).data() || {}
  const cleared = notificationPosition(state.clearedThrough)
  const read = newestNotificationPosition(notificationPosition(state.readThrough), cleared)
  const events = db.collection(COLLECTIONS.ADMIN_NOTIFICATIONS)
  let visible: Query = events.orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc')
  if (cleared) visible = visible.endBefore(cleared.createdAt, cleared.id)
  let unread = visible
  if (read) unread = unread.endBefore(read.createdAt, read.id)
  return { events, visible, unread, read }
}

export async function getAdminNotificationUnreadCount(adminEmail: string): Promise<number> {
  const { unread } = await adminNotificationQueries(adminEmail)
  return (await unread.count().get()).data().count
}

export async function listAdminNotifications(adminEmail: string, cursor?: string): Promise<AdminNotificationPage> {
  const { events, read, unread, visible: initialVisible } = await adminNotificationQueries(adminEmail)
  let visible = initialVisible
  if (cursor) {
    const document = await events.doc(cursor).get()
    const position = notificationPosition({ id: document.id, createdAt: document.data()?.createdAt })
    if (!position) throw new Error('INVALID_NOTIFICATION_CURSOR')
    visible = visible.startAfter(position.createdAt, position.id)
  }
  const [snapshot, unreadSnapshot] = await Promise.all([visible.limit(21).get(), unread.count().get()])
  const documents = snapshot.docs.slice(0, 20)
  return {
    notifications: documents.map((document) => {
      const data = document.data()
      const position = notificationPosition({ id: document.id, createdAt: data.createdAt })!
      return {
        id: document.id, type: 'leave_submitted', leaveId: data.leaveId,
        staffEmail: data.staffEmail, startDate: data.startDate, endDate: data.endDate,
        durationDays: data.durationDays, createdAt: data.createdAt.toDate().toISOString(),
        unread: !read || compareNotificationPositions(position, read) > 0,
      }
    }),
    unreadCount: unreadSnapshot.data().count,
    nextCursor: snapshot.size > 20 ? documents.at(-1)!.id : null,
  }
}

export async function updateAdminNotifications(adminEmail: string, action: 'read' | 'clear', throughId: string) {
  const db = ensureDb()
  const stateRef = adminNotificationStateRef(adminEmail)
  const eventRef = db.collection(COLLECTIONS.ADMIN_NOTIFICATIONS).doc(throughId)
  await db.runTransaction(async (transaction) => {
    const [event, state] = await Promise.all([transaction.get(eventRef), transaction.get(stateRef)])
    const through = notificationPosition({ id: event.id, createdAt: event.data()?.createdAt })
    if (!through) throw new Error('NOTIFICATION_NOT_FOUND')
    const data = state.data() || {}
    const cleared = newestNotificationPosition(notificationPosition(data.clearedThrough), action === 'clear' ? through : null)
    const read = newestNotificationPosition(newestNotificationPosition(notificationPosition(data.readThrough), cleared), through)
    transaction.set(stateRef, {
      readThrough: read,
      ...(cleared ? { clearedThrough: cleared } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true })
  })
}

export async function deletePendingLeaveRequest(id: string, staffEmail: string) {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.LEAVE_REQUESTS).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('LEAVE_NOT_FOUND')
    const data = snapshot.data() || {}
    if (String(data.staffEmail || '').trim().toLowerCase() !== staffEmail.trim().toLowerCase()) throw new Error('LEAVE_NOT_FOUND')
    if (data.status === 'approved' || data.status === 'rejected') throw new Error('LEAVE_NOT_PENDING')
    transaction.delete(docRef)
  })
}

export async function deleteLeaveRequestAsAdmin(id: string): Promise<LeaveRequestRecord> {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.LEAVE_REQUESTS).doc(id)
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('LEAVE_NOT_FOUND')
    const leave = mapDocToLeaveRequest(snapshot)
    transaction.delete(docRef)
    return leave
  })
}

export async function updateLeaveRequestStatus(id: string, status: 'approved' | 'rejected', decisionNote = '', payrollTreatment: LeavePayrollTreatment = 'auto') {
  const db = ensureDb()
  const docRef = db.collection(COLLECTIONS.LEAVE_REQUESTS).doc(id)
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(docRef)
    if (!snapshot.exists) throw new Error('LEAVE_NOT_FOUND')
    if (snapshot.data()?.status !== 'pending') throw new Error('LEAVE_DECISION_LOCKED')
    const leave = mapDocToLeaveRequest(snapshot)
    if (status === 'approved' && leave.durationType === 'half_day' && payrollTreatment !== 'cl' && payrollTreatment !== 'lop') throw new Error('HALF_DAY_TREATMENT_REQUIRED')
    transaction.update(docRef, {
      status,
      decisionNote: decisionNote.trim(),
      payrollTreatment: status === 'approved' ? (leave.durationType === 'half_day' ? payrollTreatment : 'auto') : 'auto',
      updatedAt: FieldValue.serverTimestamp(),
    })
  })
  return mapDocToLeaveRequest(await docRef.get())
}
