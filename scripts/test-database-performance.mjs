import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import crypto from 'node:crypto'
import ts from 'typescript'

// Only extracted functions and in-memory Firestore doubles are executed.
// Firebase initialization, environment credentials and maintenance are never run.
const source = readFileSync('src/lib/firestore.ts', 'utf8')
const ast = ts.createSourceFile('firestore.ts', source, ts.ScriptTarget.Latest, true)
const fn = (name) => ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(ast)
function compile(source, globals = {}) {
  const exports = {}
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Date, Buffer, crypto, ...globals })
  return exports
}
const collections = { WORK_SESSIONS: 'work', EXPENSES: 'expenses', STAFF: 'staff', SALARIES: 'salaries', PAYROLL: 'payroll', AUDIT_LOG: 'audit', PROPERTIES: 'properties', SETTINGS: 'settings', REVENUE_INVOICES: 'revenue', FINANCE_INVOICES: 'invoices', FINANCE_INVOICE_KEYS: 'keys' }
const work = Array.from({ length: 1000 }, (_, index) => ({
  id: String(index), staffEmail: 'staff@example.test', workDate: index < 990 ? '2025-01-01' : '2026-09-10',
  status: index === 999 ? 'active' : 'completed', startedAt: String(index),
}))
work.push({ id: 'other', staffEmail: 'other@example.test', workDate: '2026-09-10', status: 'active' })
let reads = 0
let aggregates = 0
let missingIndex = false
let backendError = null
class Query {
  constructor(rows, filters = []) { this.rows = rows; this.filters = filters }
  where(field, operator, value) {
    return new Query(this.rows.filter((row) => operator === '>=' ? row[field] >= value : operator === '<=' ? row[field] <= value : row[field] === value), [...this.filters, field])
  }
  select() { return this }
  async get() {
    if (backendError) throw backendError
    if (missingIndex && this.filters.includes('workDate') && this.filters.includes('staffEmail')) throw { code: 9 }
    reads += this.rows.length
    return { docs: this.rows.map((row) => ({ id: row.id, data: () => row })), size: this.rows.length }
  }
  count() { return { get: async () => {
    if (backendError) throw backendError
    if (missingIndex && this.rows.length && this.filters.includes('staffEmail') && this.filters.includes('status')) throw { code: 9 }
    aggregates++
    return { data: () => ({ count: this.rows.length }) }
  } } }
}
const { getDashboardSummary, listWorkSessions } = compile(fn('getDashboardSummary') + '\n' + fn('listWorkSessions'), {
  db: { collection: () => new Query(work) },
  ensureDb: () => ({ collection: (name) => new Query(name === 'work' ? work : []) }),
  COLLECTIONS: collections, isMissingIndexError: (error) => error.code === 9,
  getApprovedExpenseTotal: async () => 123, pruneOldWorkSessions: async () => 0,
  mapDocToWorkSession: (document) => document.data(),
  addUtcMonths: () => new Date('2026-09-01'), WORK_SESSION_RETENTION_MONTHS: 3,
})
assert.equal((await getDashboardSummary(' STAFF@example.test ')).activeWorkSessions, 1)
assert.equal(reads, 0, 'Indexed dashboard count must not fetch historical documents')
assert.ok(aggregates > 0)
const range = { from: '2026-09-01', to: '2026-09-30' }
const indexed = await listWorkSessions(' STAFF@example.test ', range)
assert.equal(indexed.length, 10)
assert.equal(reads, 10, 'Only matching employee/date rows should be fetched: 1000 -> 10')
missingIndex = true
reads = 0
const fallback = await listWorkSessions('staff@example.test', range)
assert.equal(JSON.stringify(fallback), JSON.stringify(indexed))
assert.equal(reads, 1000)
assert.equal((await getDashboardSummary('staff@example.test')).activeWorkSessions, 1)
backendError = Object.assign(new Error('unavailable'), { code: 14 })
await assert.rejects(listWorkSessions('staff@example.test', range), /unavailable/)
await assert.rejects(getDashboardSummary('staff@example.test'), /unavailable/)
console.log('PASS Indexed counts: 0 historical docs; date query: 1000 -> 10 docs; fallback parity, ownership, operational error propagation')

let salaryReads = 0
let writes = []
const staffData = { email: 'staff@example.test', annualCtc: 120000, active: true }
const db = {
  collection: (name) => ({ doc: (id) => ({ name, id, get: async () => ({ exists: true, data: () => staffData }) }) }),
  runTransaction: async (callback) => callback({
    get: async (ref) => {
      if (ref.name === 'salaries') salaryReads++
      return { exists: true, data: () => ref.name === 'staff' ? staffData : { baseSalary: 10000, history: [] } }
    },
    update: (ref, data) => writes.push({ name: ref.name, data }),
    set: (ref, data) => writes.push({ name: ref.name, data }),
  }),
}
const { updateStaffAccount } = compile(fn('updateStaffAccount'), {
  ensureDb: () => db, COLLECTIONS: collections,
  FieldValue: { serverTimestamp: () => 'now', increment: (value) => value },
  mapDocToStaff: (document) => document.data(), mapDocToSalary: (document) => document.data(),
  currentPayrollMonth: () => '2026-09', PAYROLL_START_MONTH: '2026-08',
})
await updateStaffAccount('employee', { clientAccess: { revenueManagement: true, otaOnboarding: false } })
assert.equal(salaryReads, 0)
assert.equal(writes.length, 1)
writes = []
await updateStaffAccount('employee', { annualCtc: 240000 })
assert.equal(salaryReads, 1)
assert.equal(writes.find((write) => write.name === 'salaries').data.baseSalary, 20000)
console.log('PASS Non-salary edits: 1 unnecessary salary read -> 0; salary history updates preserved')

// Invoice duplicate protection must find a legacy match beyond row 50.
const legacy = Array.from({ length: 60 }, (_, index) => ({
  id: `invoice-${index}`, service: 'revenue_management', billingPeriod: index === 55 ? '2026-09' : '2026-08',
  status: 'pending', invoiceNumber: `PP-RMS-09-26-${index + 1}`, invoiceDate: '2026-09-30', dueDate: '2026-10-10',
  amount: 500, reportUrl: '', createdAt: String(index),
}))
const snapshot = (data, id) => ({ exists: !!data, id, data: () => data })
let counterReads = 0
const invoiceDb = {
  collection: (name) => ({
    doc: (id = 'new') => ({ name, id, get: async () => snapshot(legacy.find((row) => row.id === id), id) }),
    where: () => ({ query: true, limit: () => assert.fail('Duplicate safety lookup must not truncate history') }),
  }),
  runTransaction: async (callback) => callback({
    get: async (ref) => {
      if (ref.query) return { docs: legacy.map((row) => snapshot(row, row.id)) }
      if (ref.name === 'settings') counterReads++
      return snapshot(ref.name === 'properties' ? { status: 'active' } : null, ref.id)
    },
    set: (ref) => assert.equal(ref.name, 'keys', 'Existing legacy invoice must only repair its idempotency key'),
  }),
}
const { createRevenueInvoiceSequence } = compile(fn('createRevenueInvoiceSequence'), {
  ensureDb: () => invoiceDb, COLLECTIONS: collections, roundCurrency: (value) => value,
  createDocumentId: () => 'new', mapDocToFinanceInvoice: (doc) => ({ id: doc.id, ...doc.data() }),
  FieldValue: { serverTimestamp: () => 'now' }, requestAuditLogPrune: () => assert.fail('No new invoice should be created'),
})
const existing = await createRevenueInvoiceSequence('property', { invoiceDate: '2026-09-30', dueDate: '2026-10-10', amount: 500, billingPeriod: '2026-09' })
assert.equal(existing.created, false)
assert.equal(existing.invoice.id, 'invoice-55')
assert.equal(counterReads, 0)
console.log('PASS Legacy invoice beyond row 50 reused without duplicate/counter writes')

const indexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8'))
for (const [collection, fields] of [
  ['work_sessions', ['staffEmail', 'status']], ['work_sessions', ['staffEmail', 'workDate']],
  ['finance_payments', ['service', 'paymentDate', 'amount']],
]) assert.ok(indexes.indexes.some((index) => index.collectionGroup === collection && JSON.stringify(index.fields.map((field) => field.fieldPath)) === JSON.stringify(fields)))
assert.equal(indexes.fieldOverrides.find((field) => field.fieldPath === 'expiresAt').ttl, false)
console.log('PASS Additive query indexes declared; TTL remains disabled')
