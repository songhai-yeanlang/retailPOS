export const toCents = (amount: number): number => {
  if (!Number.isFinite(amount) || amount === 0) {
    return 0;
  }
  const sign = amount < 0 ? -1 : 1;
  const cents = sign * Math.round((Math.abs(amount) + Number.EPSILON) * 100);
  return cents === 0 ? 0 : cents;
};

export const round2 = (value: number): number => {
  if (!Number.isFinite(value) || value === 0) {
    return 0;
  }
  const sign = value < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
  return rounded === 0 ? 0 : rounded;
};

export const moneyUtil = {
  toCents,
  round2,
};

export default moneyUtil;
