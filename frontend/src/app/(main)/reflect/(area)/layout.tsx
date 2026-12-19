import { AreaLayout } from '@/components/area-layout';

import { REFLECT_TABS } from '../tabs';

export default function ReflectLayout({ children }: { children: React.ReactNode }) {
  return (
    <AreaLayout title='기록·회고' tabs={REFLECT_TABS}>
      {children}
    </AreaLayout>
  );
}
