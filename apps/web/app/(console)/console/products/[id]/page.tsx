import type { Metadata } from 'next';
import { SellerOnly } from '../../../../../components/site/console-shell';
import { ProductEditor } from './editor';

export const metadata: Metadata = { title: 'Product · Business Console · Mercado Atlas' };

export default function Page() {
  return (
    <SellerOnly>
      <ProductEditor />
    </SellerOnly>
  );
}
