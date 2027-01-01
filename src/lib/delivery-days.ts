// US delivery in business days, as the FAQ answers say it. Read from deliveryEstimate(), which the
// checkout also uses, so an answer never promises a different time. Kept out of shipCountries.ts
// because that file is synced from SMP (scripts/sync-store-engine.mjs).
import { deliveryEstimate } from './shipCountries';

const range = (hardcover: boolean): string => {
	const days = deliveryEstimate('US', hardcover);
	if (!days) throw new Error('delivery-days: the US has no delivery estimate');
	return `${days[0]}–${days[1]}`;
};

export const usDeliveryDays = () => ({ paperback: range(false), hardcover: range(true) });
