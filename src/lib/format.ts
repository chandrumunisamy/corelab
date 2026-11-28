import type { Charge } from '../../shared/types';

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
});
export const money = (value: number) => currency.format(value);

export function postingName(charge: Charge) {
  switch (charge.postingKind) {
    case 'transfer_credit': return 'Returned to original grant';
    case 'transfer_debit': return 'Charge to replacement grant';
    case 'cancellation': return 'Refund';
    case 'legacy_credit': return 'Historical credit';
    default: return 'Charge';
  }
}

export function chargeStage(charge: Charge) {
  const statuses = {
    pending: 'Awaiting finance review',
    confirmed: 'Accepted by finance',
    rejected: 'Rejected by finance',
    refunded: 'Credited to grant',
    recharged: 'Moved to another grant',
  } as const;
  return statuses[charge.status];
}
