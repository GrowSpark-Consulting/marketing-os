'use client';

/**
 * The section editor of one page (Week 4 plan day 23; V1 plan 3.2: sections, no free drag-and-drop). Add a section or
 * a template, edit it, hide it, copy it, move it up or down, delete it, or save it as a template. Every change sends
 * the site's draft version; when somebody else saved since, the page is loaded again.
 */
import {
  SECTION_TYPE_OPTIONS,
  isAiWritableSection,
  sectionContentSchema,
  type Page,
  type Section,
  type SectionContent,
  type SectionTemplate,
  type SectionType,
} from '@marketing-os/contracts';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, Modal, TextField, useToast } from '@/components/ui';
import { newIdempotencyKey } from '@/lib/api/hooks';
import type { WebsiteEndpoints } from '@/lib/api/endpoints-website';
import { SectionFields, type FormOption, type MediaOption } from './section-fields';
import { isDraftChanged, websiteErrorText } from './website-errors';

type Props = {
  businessId: string;
  page: Page;
  onPage: (page: Page) => void;
  /** Load the page again (after somebody else's change). */
  reload: () => Promise<void>;
  api: Pick<
    WebsiteEndpoints,
    | 'addSection'
    | 'updateSection'
    | 'duplicateSection'
    | 'reorderSections'
    | 'deleteSection'
    | 'createTemplate'
    | 'writeSectionWithAi'
  >;
  templates: readonly SectionTemplate[];
  images: readonly MediaOption[];
  forms: readonly FormOption[];
  canEdit: boolean;
};

const typeLabel = (type: SectionType) =>
  SECTION_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type;

/** A short line that says which section it is. */
function summary(content: SectionContent): string {
  switch (content.type) {
    case 'hero':
    case 'cta':
      return content.heading;
    case 'contact_form':
    case 'map':
    case 'contact_details':
    case 'text':
      return content.heading ?? '';
    case 'gallery':
      return `${content.heading ?? ''} (${String(content.images.length)} pictures)`.trim();
    default:
      return `${content.heading ?? ''} (${String(content.items.length)})`.trim();
  }
}

/** A new section of a type, filled with words to change. */
function starterContent(type: SectionType, forms: readonly FormOption[]): SectionContent | null {
  const raw: Record<SectionType, unknown> = {
    hero: { type, version: 1, heading: 'Your heading here' },
    text: {
      type,
      version: 1,
      body: [{ type: 'paragraph', children: [{ type: 'text', text: 'Write your text here.' }] }],
    },
    features: { type, version: 1, items: [{ title: 'A point people care about' }] },
    services: { type, version: 1, items: [{ title: 'A service you offer' }] },
    testimonials: {
      type,
      version: 1,
      items: [{ quote: 'What a happy customer said.', name: 'Their name' }],
    },
    pricing: { type, version: 1, items: [{ name: 'Basic', price: '₹999' }] },
    faq: {
      type,
      version: 1,
      items: [
        {
          question: 'A question people ask',
          answer: [{ type: 'paragraph', children: [{ type: 'text', text: 'The answer.' }] }],
        },
      ],
    },
    gallery: null,
    contact_form: forms[0] === undefined ? null : { type, version: 1, formId: forms[0].id },
    cta: {
      type,
      version: 1,
      heading: 'Ready to get started?',
      button: { label: 'Contact us', href: '/contact' },
    },
    map: { type, version: 1 },
    contact_details: { type, version: 1 },
  };
  const parsed = sectionContentSchema.safeParse(raw[type]);
  return parsed.success ? parsed.data : null;
}

export function SectionEditor({
  businessId,
  page,
  onPage,
  reload,
  api,
  templates,
  images,
  forms,
  canEdit,
}: Props) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ section: Section; content: SectionContent } | null>(
    null,
  );
  const [adding, setAdding] = useState<{ position: number } | null>(null);
  const [saving, setSaving] = useState<Section | null>(null);
  const [templateName, setTemplateName] = useState('');
  const [deleting, setDeleting] = useState<Section | null>(null);
  const [rewriting, setRewriting] = useState<{
    section: Section;
    instruction: string;
    proposal: SectionContent | null;
  } | null>(null);

  const siteId = page.siteId;
  const version = page.siteDraftVersion;

  async function run(action: () => Promise<Page | null>, done?: string) {
    setBusy(true);
    try {
      const next = await action();
      if (next !== null) onPage(next);
      if (done !== undefined) toast.show({ title: done, variant: 'success' });
      return true;
    } catch (error) {
      if (isDraftChanged(error)) {
        await reload();
        toast.show({
          title: 'Somebody else changed this site',
          description: 'The page is up to date now. Make your change again.',
          variant: 'warning',
        });
      } else {
        toast.show({ title: 'Not saved', description: websiteErrorText(error), variant: 'danger' });
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  const move = (index: number, by: -1 | 1) => {
    const ids = page.sections.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + by, 0, moved);
    void run(() =>
      api.reorderSections(businessId, siteId, page.id, { draftVersion: version, sectionIds: ids }),
    );
  };

  const addFrom = async (
    position: number,
    choice: { type: SectionType } | { templateId: string },
  ) => {
    let body;
    if ('templateId' in choice) {
      body = { draftVersion: version, position, templateId: choice.templateId };
    } else {
      const content = starterContent(choice.type, forms);
      if (content === null) {
        toast.show({
          title: 'Not added',
          description:
            choice.type === 'gallery'
              ? 'Upload pictures in the Media Library first.'
              : 'Make a form first.',
          variant: 'warning',
        });
        return;
      }
      body = { draftVersion: version, position, content };
    }
    if (
      await run(
        () => api.addSection(businessId, siteId, page.id, body, newIdempotencyKey()),
        'Section added',
      )
    ) {
      setAdding(null);
    }
  };

  return (
    <div className="space-y-4">
      {page.sections.length === 0 ? (
        <EmptyState
          title="This page has no sections yet"
          description="Add a banner, some text or a form. Visitors see the sections in this order."
          action={
            canEdit ? (
              <Button
                onClick={() => {
                  setAdding({ position: 0 });
                }}
                disabled={busy}
              >
                Add a section
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ol className="space-y-3">
          {page.sections.map((section, index) => (
            <li key={section.id}>
              <Card className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-body font-semibold text-fg">
                      {typeLabel(section.content.type)}{' '}
                      {section.hidden ? <Badge tone="neutral">Hidden</Badge> : null}
                    </p>
                    <p className="truncate text-caption text-fg-subtle">
                      {summary(section.content) || ' '}
                    </p>
                  </div>
                  {canEdit ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setEditing({ section, content: section.content });
                        }}
                      >
                        Edit
                      </Button>
                      {isAiWritableSection(section.content.type) ? (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={busy}
                          onClick={() => {
                            setRewriting({ section, instruction: '', proposal: null });
                          }}
                        >
                          Write with AI
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy || index === 0}
                        onClick={() => {
                          move(index, -1);
                        }}
                        aria-label={`Move ${typeLabel(section.content.type)} up`}
                      >
                        Up
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy || index === page.sections.length - 1}
                        onClick={() => {
                          move(index, 1);
                        }}
                        aria-label={`Move ${typeLabel(section.content.type)} down`}
                      >
                        Down
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy}
                        onClick={() =>
                          void run(() =>
                            api.updateSection(businessId, siteId, page.id, section.id, {
                              draftVersion: version,
                              hidden: !section.hidden,
                            }),
                          )
                        }
                      >
                        {section.hidden ? 'Show' : 'Hide'}
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () =>
                              api.duplicateSection(
                                businessId,
                                siteId,
                                page.id,
                                section.id,
                                version,
                                newIdempotencyKey(),
                              ),
                            'Section copied',
                          )
                        }
                      >
                        Copy
                      </Button>
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={busy}
                        onClick={() => {
                          setSaving(section);
                          setTemplateName('');
                        }}
                      >
                        Save as template
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => {
                          setDeleting(section);
                        }}
                      >
                        Delete
                      </Button>
                    </div>
                  ) : null}
                </div>
              </Card>
              {canEdit ? (
                <div className="mt-2 flex justify-center">
                  <Button
                    size="sm"
                    variant="subtle"
                    disabled={busy}
                    onClick={() => {
                      setAdding({ position: index + 1 });
                    }}
                  >
                    Add a section here
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}

      <Modal
        open={adding !== null}
        onOpenChange={(open) => {
          if (!open) setAdding(null);
        }}
        title="Add a section"
        description="Start from a type, or from a saved template."
      >
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {SECTION_TYPE_OPTIONS.map((option) => (
              <Button
                key={option.value}
                variant="secondary"
                disabled={busy}
                onClick={() => void addFrom(adding?.position ?? 0, { type: option.value })}
              >
                {option.label}
              </Button>
            ))}
          </div>
          {templates.length > 0 ? (
            <div className="space-y-2">
              <p className="text-body font-semibold">Templates</p>
              {templates.map((template) => (
                <Button
                  key={template.id}
                  variant="subtle"
                  disabled={busy}
                  onClick={() => void addFrom(adding?.position ?? 0, { templateId: template.id })}
                >
                  {template.name} ({typeLabel(template.type)})
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title={editing === null ? '' : `Edit ${typeLabel(editing.content.type)}`}
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setEditing(null);
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (editing === null) return;
                void run(
                  () =>
                    api.updateSection(businessId, siteId, page.id, editing.section.id, {
                      draftVersion: version,
                      content: editing.content,
                    }),
                  'Section saved',
                ).then((ok) => {
                  if (ok) setEditing(null);
                });
              }}
            >
              Save section
            </Button>
          </>
        }
      >
        {editing === null ? null : (
          <SectionFields
            content={editing.content}
            onChange={(content) => {
              setEditing({ ...editing, content });
            }}
            images={images}
            forms={forms}
          />
        )}
      </Modal>

      <Modal
        open={rewriting !== null}
        onOpenChange={(open) => {
          if (!open) setRewriting(null);
        }}
        title="Write with AI"
        description="AI rewrites the words of this section from your Business Brain. Pictures and links stay. Nothing changes until you use it."
        size="lg"
        footer={
          rewriting === null ? null : rewriting.proposal === null ? (
            <>
              <Button
                onClick={() => {
                  setRewriting(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={busy || rewriting.instruction.trim() === ''}
                onClick={() => {
                  const current = rewriting;
                  setBusy(true);
                  void api
                    .writeSectionWithAi(businessId, siteId, page.id, current.section.id, {
                      draftVersion: version,
                      instruction: current.instruction.trim(),
                    })
                    .then((answer) => {
                      setRewriting({ ...current, proposal: answer.content });
                    })
                    .catch(async (error: unknown) => {
                      if (isDraftChanged(error)) {
                        setRewriting(null);
                        await reload();
                      }
                      toast.show({
                        title: 'AI did not write it',
                        description: websiteErrorText(error),
                        variant: 'danger',
                      });
                    })
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                Write it
              </Button>
            </>
          ) : (
            <>
              <Button
                onClick={() => {
                  setRewriting({ ...rewriting, proposal: null });
                }}
              >
                Try other words
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  const { section, proposal } = rewriting;
                  if (proposal === null) return;
                  void run(
                    () =>
                      api.updateSection(businessId, siteId, page.id, section.id, {
                        draftVersion: version,
                        content: proposal,
                      }),
                    'Section saved',
                  ).then((ok) => {
                    if (ok) setRewriting(null);
                  });
                }}
              >
                Use it
              </Button>
            </>
          )
        }
      >
        {rewriting === null ? null : rewriting.proposal === null ? (
          <TextField
            label="What should change?"
            value={rewriting.instruction}
            maxLength={500}
            hint="For example: make it shorter, or mention the free first visit."
            onChange={(e) => {
              setRewriting({ ...rewriting, instruction: e.target.value });
            }}
          />
        ) : (
          <SectionFields
            content={rewriting.proposal}
            onChange={(content) => {
              setRewriting({ ...rewriting, proposal: content });
            }}
            images={images}
            forms={forms}
          />
        )}
      </Modal>

      <Modal
        open={saving !== null}
        onOpenChange={(open) => {
          if (!open) setSaving(null);
        }}
        title="Save as a template"
        description="Insert it again on any page of any of your sites."
        footer={
          <Button
            disabled={busy || templateName.trim() === '' || saving === null}
            onClick={() => {
              if (saving === null) return;
              void run(async () => {
                await api.createTemplate(
                  businessId,
                  {
                    name: templateName.trim(),
                    fromSection: { siteId, pageId: page.id, sectionId: saving.id },
                  },
                  newIdempotencyKey(),
                );
                setSaving(null);
                return null;
              }, 'Template saved');
            }}
          >
            Save template
          </Button>
        }
      >
        <TextField
          label="Name"
          value={templateName}
          maxLength={80}
          onChange={(e) => {
            setTemplateName(e.target.value);
          }}
        />
      </Modal>

      <Modal
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="Delete this section?"
        description="It is removed from the draft. The live site changes only when you publish."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setDeleting(null);
              }}
            >
              Keep it
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                if (deleting === null) return;
                void run(
                  () => api.deleteSection(businessId, siteId, page.id, deleting.id, version),
                  'Section deleted',
                ).then(() => {
                  setDeleting(null);
                });
              }}
            >
              Delete section
            </Button>
          </>
        }
      />
    </div>
  );
}

export { typeLabel as sectionTypeLabel };
