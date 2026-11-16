import { todayInTimeZone } from './date-only'

type PaymentDateRecord = { paymentStatus?: string; paidAt?: string }

/** Compare calendar days in the same timezone used by ExpensePaymentDate. */
export function matchesExpensePaymentDate(expense: PaymentDateRecord, from: string, to: string) {
  if (!from && !to) return true
  if (expense.paymentStatus !== 'paid' || !expense.paidAt) return false
  const paidAt = new Date(expense.paidAt)
  if (!Number.isFinite(paidAt.getTime())) return false
  const day = todayInTimeZone('Asia/Kolkata', paidAt)
  return (!from || day >= from) && (!to || day <= to)
}
