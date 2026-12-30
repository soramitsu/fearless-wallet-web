import type { SwapOptions } from '@/interfaces';

export type CreateSwapResult = {
  amountA: string;
  amountB: string;
  minMaxValue: string;
  AToB: string;
  BToA: string;
  route: string;
  swapOptions: SwapOptions;
};
