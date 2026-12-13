import type { ReactElement, ReactNode } from 'react';
import { PluginSiteTemplate, SectionBand } from '@helms-ai/ui';
import { openSourceLink } from '../../templates/GuideSite';
import type { PluginSiteConfig, PluginVersionMeta } from '../../types';

export interface CrewSiteTemplateProps {
  readonly config: PluginSiteConfig;
  readonly meta: PluginVersionMeta;
  readonly hasDocs: boolean;
  readonly docsConceptCount: number;
  readonly isDocsView: boolean;
  readonly onNavigate: (href: string) => void;
  readonly onSearchClick?: (() => void) | undefined;
  readonly docsView: ReactNode;
  readonly workbenchSlot: ReactNode;
  readonly searchModalSlot?: ReactNode;
}

/** Atomic Design — Template: Composes @helms-ai/ui PluginSiteTemplate with the live Crew Workbench. */
export function CrewSiteTemplate({
  config,
  meta,
  hasDocs,
  docsConceptCount,
  isDocsView,
  onNavigate,
  onSearchClick,
  docsView,
  workbenchSlot,
  searchModalSlot,
}: CrewSiteTemplateProps): ReactElement {
  return (
    <>
      <PluginSiteTemplate
        config={config}
        extraNavLinks={[openSourceLink(config.name)]}
        meta={meta}
        hasDocs={hasDocs}
        docsConceptCount={docsConceptCount}
        isDocsView={isDocsView}
        onNavigate={onNavigate}
        onSearchClick={onSearchClick}
        docsView={docsView}
      />
      {!isDocsView && (
        <SectionBand
          id="workbench"
          heading="Interactive Context Role Router & Hook Simulator"
          subhead="Running Crew's browser-native strict TypeScript core directly in your browser — inspect dynamic GoF/EIP routing slips, rulebook-hub policy merges, and live Claude/Antigravity prompt hook payloads."
        >
          {workbenchSlot}
        </SectionBand>
      )}
      {searchModalSlot}
    </>
  );
}
