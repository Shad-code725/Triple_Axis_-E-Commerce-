import type { Metadata } from 'next';
import { SellerOnly } from '../../../../components/site/console-shell';
import { ProductList } from './product-list';

export const metadata: Metadata = { title: 'Products · Business Console · Mercado Atlas' };

export default function Page() {
  return (
    <SellerOnly>
      <ProductList />
    </SellerOnly>
  );
}
