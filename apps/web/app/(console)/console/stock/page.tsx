import type { Metadata } from 'next';
import { SellerOnly } from '../../../../components/site/console-shell';
import { StockScreen } from './stock';

export const metadata: Metadata = { title: 'Stock · Business Console · Mercado Atlas' };

export default function Page() {
  return (
    <SellerOnly>
      <StockScreen />
    </SellerOnly>
  );
}
