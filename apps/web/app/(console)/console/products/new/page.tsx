import type { Metadata } from 'next';
import { SellerOnly } from '../../../../../components/site/console-shell';
import { NewProduct } from './new-product';

export const metadata: Metadata = { title: 'Add a product · Business Console · Mercado Atlas' };

export default function Page() {
  return (
    <SellerOnly>
      <NewProduct />
    </SellerOnly>
  );
}
