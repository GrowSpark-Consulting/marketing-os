import type { CampaignDraft } from '@marketing-os/contracts';
import type { CampaignStepBodies, EditableStep } from '@/lib/api/endpoints-campaigns';
import type { AllEdits, Problems } from './campaign-model';

/** What every step of the wizard gets. A step only shows and changes; the wizard saves. */
export type StepProps<S extends EditableStep> = {
  draft: CampaignDraft;
  edits: AllEdits[S];
  onEdit: (part: AllEdits[S]) => void;
  /** Problems by path (`locations.0.radiusKm`). */
  problems: Problems;
  /** Warnings by path: worth showing, never blocking. */
  warnings: Problems;
  readOnly: boolean;
  /** A save or check is running: nothing else can be sent. */
  saving: boolean;
};

/** Saves a ready-made body at once; false when it was not saved (the wizard shows why). */
export type SaveNow<S extends EditableStep> = (body: CampaignStepBodies[S]) => Promise<boolean>;
