import type { Grant } from '../../shared/types';
import { money } from './format';

export function formatDeadline(value: string, timeZone?: string) {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone, timeZoneName: 'short',
  }).format(new Date(value));
}

export function grantOptions(grants: Grant[], timeZone: string) {
  return grants.map((grant) => ({
    value: grant.id, label: grant.code,
    description: Date.parse(grant.expires) < Date.now()
      ? 'Expired · ' + money(grant.balance) + ' remaining on record'
      : money(grant.balance) + ' left · Expires ' + formatDeadline(grant.expires, timeZone),
  }));
}

export function fundingIssue(grant: Grant | undefined, total: number, at = Date.now()) {
  if (!grant) return 'Choose a research grant.';
  const expiry = Date.parse(grant.expires);
  if (expiry < Date.now()) return 'This grant has expired. Choose a different grant.';
  if (expiry < at) return 'This grant expires before the session starts. Choose an earlier date or a different grant.';
  if (grant.balance < total) return 'This grant has ' + money(grant.balance) + ' left and the request costs ' + money(total) + '. Choose another grant.';
  return '';
}
