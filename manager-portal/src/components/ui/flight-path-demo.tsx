'use client';

import * as React from 'react';
import { FlightPathToc } from '@/components/ui/flight-path-toc';

const settings = {
  title: 'On This Page',
  showHeader: true,
  showProgress: true,
  showContrail: true,
  showActiveHighlight: true,
  rotateAlongPath: true,
  theme: 'auto',
};

type DemoProps = Partial<typeof settings>;

export function Demo(props: DemoProps) {
  const merged = { ...settings, ...props };
  const resolvedTheme =
    merged.theme === 'light' || merged.theme === 'dark'
      ? merged.theme
      : 'auto';

  return (
    <div className="flex min-h-[420px] w-full items-center justify-center p-6">
      <FlightPathToc
        title={String(merged.title)}
        showHeader={Boolean(merged.showHeader)}
        showProgress={Boolean(merged.showProgress)}
        showContrail={Boolean(merged.showContrail)}
        showActiveHighlight={Boolean(merged.showActiveHighlight)}
        rotateAlongPath={Boolean(merged.rotateAlongPath)}
        theme={resolvedTheme}
      />
    </div>
  );
}

export const demo = Demo;
export default Demo;
