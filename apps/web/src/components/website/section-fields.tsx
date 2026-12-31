'use client';

/**
 * The fields of one section, by type (contracts modules/website/sections.ts). Layouts, icons and columns are fixed
 * lists; pictures are chosen from the media library; links are checked by the API (only https, http, mailto, tel or a
 * path of this site).
 */
import {
  FEATURE_ICONS,
  GALLERY_LAYOUTS,
  HERO_LAYOUTS,
  SECTION_BACKGROUNDS,
  SECTION_LIMITS,
  type DraftImage,
  type Link,
  type SectionContent,
} from '@marketing-os/contracts';
import type { ReactNode } from 'react';
import { Button, Checkbox, Select, TextAreaField, TextField } from '@/components/ui';
import { plainToRichText, richTextToPlain } from './rich-text';

export type MediaOption = { id: string; label: string };
export type FormOption = { id: string; label: string };

type Props<T extends SectionContent> = {
  content: T;
  onChange: (content: T) => void;
  images: readonly MediaOption[];
  forms: readonly FormOption[];
};

const words = (value: string) => value.replace(/_/g, ' ');

function ImageSelect({
  label,
  value,
  images,
  onChange,
  required = false,
}: {
  label: string;
  value: DraftImage | null;
  images: readonly MediaOption[];
  onChange: (value: DraftImage | null) => void;
  required?: boolean;
}) {
  return (
    <Select
      label={label}
      value={value?.mediaId ?? ''}
      onChange={(e) => {
        onChange(e.target.value === '' ? null : { mediaId: e.target.value });
      }}
      hint={images.length === 0 ? 'Upload pictures in the Media Library first.' : undefined}
    >
      {required ? null : <option value="">No picture</option>}
      {required && value === null ? <option value="">Choose a picture</option> : null}
      {images.map((image) => (
        <option key={image.id} value={image.id}>
          {image.label}
        </option>
      ))}
    </Select>
  );
}

function LinkFields({
  label,
  value,
  onChange,
  optional = true,
}: {
  label: string;
  value: Link | null;
  onChange: (value: Link | null) => void;
  optional?: boolean;
}) {
  const link = value ?? { label: '', href: '' };
  const set = (change: Partial<Link>) => {
    const next = { ...link, ...change };
    onChange(optional && next.label === '' && next.href === '' ? null : next);
  };
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2">
      <legend className="mb-1 text-body font-semibold">{label}</legend>
      <TextField
        label="Button words"
        value={link.label}
        maxLength={60}
        onChange={(e) => {
          set({ label: e.target.value });
        }}
      />
      <TextField
        label="Goes to"
        value={link.href}
        placeholder="/contact or https://…"
        hint="A page of this site, a web address, mailto: or tel:"
        onChange={(e) => {
          set({ href: e.target.value });
        }}
      />
    </fieldset>
  );
}

function Background<T extends { background: (typeof SECTION_BACKGROUNDS)[number] }>({
  content,
  onChange,
}: {
  content: T;
  onChange: (content: T) => void;
}) {
  return (
    <Select
      label="Background"
      value={content.background}
      onChange={(e) => {
        onChange({ ...content, background: e.target.value as T['background'] });
      }}
    >
      {SECTION_BACKGROUNDS.map((b) => (
        <option key={b} value={b}>
          {words(b)}
        </option>
      ))}
    </Select>
  );
}

/** A list of cards: add, remove and move up. */
function Items<T>({
  label,
  items,
  max,
  blank,
  onChange,
  render,
}: {
  label: string;
  items: readonly T[];
  max: number;
  blank: () => T;
  onChange: (items: T[]) => void;
  render: (item: T, set: (item: T) => void, index: number) => ReactNode;
}) {
  return (
    <fieldset className="space-y-3">
      <legend className="text-body font-semibold">{label}</legend>
      {items.map((item, index) => (
        <div key={index} className="space-y-2 rounded-md border border-stroke p-3">
          {render(
            item,
            (next) => {
              onChange(items.map((it, i) => (i === index ? next : it)));
            },
            index,
          )}
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={index === 0}
              onClick={() => {
                const next = [...items];
                [next[index - 1], next[index]] = [next[index] as T, next[index - 1] as T];
                onChange(next);
              }}
            >
              Move up
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={items.length === 1}
              onClick={() => {
                onChange(items.filter((_, i) => i !== index));
              }}
            >
              Remove
            </Button>
          </div>
        </div>
      ))}
      <Button
        size="sm"
        variant="secondary"
        disabled={items.length >= max}
        onClick={() => {
          onChange([...items, blank()]);
        }}
      >
        Add another
      </Button>
    </fieldset>
  );
}

function Columns<T extends { columns: 2 | 3 | 4 }>({
  content,
  onChange,
}: {
  content: T;
  onChange: (c: T) => void;
}) {
  return (
    <Select
      label="Columns on a wide screen"
      value={String(content.columns)}
      onChange={(e) => {
        onChange({ ...content, columns: Number(e.target.value) as 2 | 3 | 4 });
      }}
    >
      <option value="2">2</option>
      <option value="3">3</option>
      <option value="4">4</option>
    </Select>
  );
}

const text = (value: string | undefined) => value ?? '';

/** The fields of a section. Each type has its own; the API checks the result again. */
export function SectionFields({ content, onChange, images, forms }: Props<SectionContent>) {
  switch (content.type) {
    case 'hero':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={content.heading}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <TextAreaField
            label="Short line under it"
            value={text(content.subheading)}
            maxLength={300}
            onChange={(e) => {
              onChange({ ...content, subheading: e.target.value });
            }}
          />
          <Select
            label="Layout"
            value={content.layout}
            onChange={(e) => {
              onChange({ ...content, layout: e.target.value as typeof content.layout });
            }}
          >
            {HERO_LAYOUTS.map((l) => (
              <option key={l} value={l}>
                {words(l)}
              </option>
            ))}
          </Select>
          <ImageSelect
            label="Picture"
            value={content.image}
            images={images}
            onChange={(image) => {
              onChange({ ...content, image });
            }}
          />
          <LinkFields
            label="Main button"
            value={content.primaryButton}
            onChange={(primaryButton) => {
              onChange({ ...content, primaryButton });
            }}
          />
          <LinkFields
            label="Second button"
            value={content.secondaryButton}
            onChange={(secondaryButton) => {
              onChange({ ...content, secondaryButton });
            }}
          />
        </div>
      );
    case 'text':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <TextAreaField
            label="Text"
            rows={8}
            value={richTextToPlain(content.body)}
            hint='An empty line starts a new paragraph. Start lines with "- " for a list, or "## " for a heading.'
            onChange={(e) => {
              onChange({ ...content, body: plainToRichText(e.target.value) });
            }}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'features':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Columns content={content} onChange={onChange} />
          <Items
            label="Points"
            items={content.items}
            max={SECTION_LIMITS.items}
            blank={() => ({ icon: null, title: 'New point' })}
            onChange={(items) => {
              onChange({ ...content, items });
            }}
            render={(item, set) => (
              <>
                <Select
                  label="Icon"
                  value={item.icon ?? ''}
                  onChange={(e) => {
                    set({
                      ...item,
                      icon: e.target.value === '' ? null : (e.target.value as typeof item.icon),
                    });
                  }}
                >
                  <option value="">No icon</option>
                  {FEATURE_ICONS.map((icon) => (
                    <option key={icon} value={icon}>
                      {words(icon)}
                    </option>
                  ))}
                </Select>
                <TextField
                  label="Title"
                  value={item.title}
                  maxLength={80}
                  onChange={(e) => {
                    set({ ...item, title: e.target.value });
                  }}
                />
                <TextAreaField
                  label="Text"
                  value={text(item.text)}
                  maxLength={400}
                  onChange={(e) => {
                    set({ ...item, text: e.target.value });
                  }}
                />
              </>
            )}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'services':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Columns content={content} onChange={onChange} />
          <Items
            label="Services"
            items={content.items}
            max={SECTION_LIMITS.items}
            blank={() => ({ title: 'New service', image: null, link: null })}
            onChange={(items) => {
              onChange({ ...content, items });
            }}
            render={(item, set) => (
              <>
                <TextField
                  label="Name"
                  value={item.title}
                  maxLength={80}
                  onChange={(e) => {
                    set({ ...item, title: e.target.value });
                  }}
                />
                <TextAreaField
                  label="What it is"
                  value={text(item.text)}
                  maxLength={600}
                  onChange={(e) => {
                    set({ ...item, text: e.target.value });
                  }}
                />
                <TextField
                  label="Price"
                  value={text(item.price)}
                  maxLength={40}
                  placeholder="From ₹999"
                  onChange={(e) => {
                    set({ ...item, price: e.target.value });
                  }}
                />
                <ImageSelect
                  label="Picture"
                  value={item.image}
                  images={images}
                  onChange={(image) => {
                    set({ ...item, image });
                  }}
                />
              </>
            )}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'testimonials':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Items
            label="Reviews"
            items={content.items}
            max={SECTION_LIMITS.items}
            blank={() => ({ quote: 'What they said', name: 'Name', rating: null, photo: null })}
            onChange={(items) => {
              onChange({ ...content, items });
            }}
            render={(item, set) => (
              <>
                <TextAreaField
                  label="What they said"
                  value={item.quote}
                  maxLength={800}
                  onChange={(e) => {
                    set({ ...item, quote: e.target.value });
                  }}
                />
                <TextField
                  label="Name"
                  value={item.name}
                  maxLength={80}
                  onChange={(e) => {
                    set({ ...item, name: e.target.value });
                  }}
                />
                <Select
                  label="Stars"
                  value={item.rating === null ? '' : String(item.rating)}
                  onChange={(e) => {
                    set({ ...item, rating: e.target.value === '' ? null : Number(e.target.value) });
                  }}
                >
                  <option value="">No stars</option>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </>
            )}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'pricing':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Items
            label="Plans"
            items={content.items}
            max={6}
            blank={() => ({
              name: 'Plan',
              price: '₹999',
              features: [],
              highlighted: false,
              button: null,
            })}
            onChange={(items) => {
              onChange({ ...content, items });
            }}
            render={(item, set) => (
              <>
                <TextField
                  label="Name"
                  value={item.name}
                  maxLength={60}
                  onChange={(e) => {
                    set({ ...item, name: e.target.value });
                  }}
                />
                <TextField
                  label="Price"
                  value={item.price}
                  maxLength={40}
                  onChange={(e) => {
                    set({ ...item, price: e.target.value });
                  }}
                />
                <TextField
                  label="Per"
                  value={text(item.period)}
                  maxLength={30}
                  placeholder="per month"
                  onChange={(e) => {
                    set({ ...item, period: e.target.value });
                  }}
                />
                <TextAreaField
                  label="What is included (one per line)"
                  value={item.features.join('\n')}
                  onChange={(e) => {
                    set({
                      ...item,
                      features: e.target.value
                        .split('\n')
                        .map((line) => line.trim())
                        .filter((line) => line !== '')
                        .slice(0, SECTION_LIMITS.pricingFeatures),
                    });
                  }}
                />
                <Checkbox
                  label="Show it as the one to pick"
                  checked={item.highlighted}
                  onChange={(checked) => {
                    set({ ...item, highlighted: checked });
                  }}
                />
              </>
            )}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'faq':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Items
            label="Questions"
            items={content.items}
            max={SECTION_LIMITS.items}
            blank={() => ({
              question: 'A question people ask',
              answer: plainToRichText('The answer.'),
            })}
            onChange={(items) => {
              onChange({ ...content, items });
            }}
            render={(item, set) => (
              <>
                <TextField
                  label="Question"
                  value={item.question}
                  maxLength={200}
                  onChange={(e) => {
                    set({ ...item, question: e.target.value });
                  }}
                />
                <TextAreaField
                  label="Answer"
                  value={richTextToPlain(item.answer)}
                  onChange={(e) => {
                    set({ ...item, answer: plainToRichText(e.target.value) });
                  }}
                />
              </>
            )}
          />
          <Background content={content} onChange={onChange} />
        </div>
      );
    case 'gallery':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Select
            label="Layout"
            value={content.layout}
            onChange={(e) => {
              onChange({ ...content, layout: e.target.value as typeof content.layout });
            }}
          >
            {GALLERY_LAYOUTS.map((l) => (
              <option key={l} value={l}>
                {words(l)}
              </option>
            ))}
          </Select>
          <Items
            label="Pictures"
            items={content.images}
            max={SECTION_LIMITS.galleryImages}
            blank={(): (typeof content.images)[number] => ({
              image: { mediaId: images[0]?.id ?? '' },
            })}
            onChange={(list) => {
              onChange({ ...content, images: list });
            }}
            render={(entry, set) => (
              <>
                <ImageSelect
                  label="Picture"
                  required
                  value={entry.image.mediaId === '' ? null : entry.image}
                  images={images}
                  onChange={(image) => {
                    set({ ...entry, image: image ?? { mediaId: '' } });
                  }}
                />
                <TextField
                  label="Caption"
                  value={text(entry.caption)}
                  maxLength={150}
                  onChange={(e) => {
                    set({ ...entry, caption: e.target.value });
                  }}
                />
              </>
            )}
          />
        </div>
      );
    case 'contact_form':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Select
            label="Form"
            value={content.formId}
            hint={
              forms.length === 0
                ? 'Make a form first, under Website, Forms. Its questions and consent boxes are set there.'
                : undefined
            }
            onChange={(e) => {
              onChange({ ...content, formId: e.target.value });
            }}
          >
            {forms.map((form) => (
              <option key={form.id} value={form.id}>
                {form.label}
              </option>
            ))}
          </Select>
        </div>
      );
    case 'cta':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={content.heading}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <TextAreaField
            label="One line under it"
            value={text(content.text)}
            maxLength={300}
            onChange={(e) => {
              onChange({ ...content, text: e.target.value });
            }}
          />
          <LinkFields
            label="Button"
            optional={false}
            value={content.button}
            onChange={(button) => {
              onChange({ ...content, button: button ?? { label: '', href: '' } });
            }}
          />
          <Checkbox
            label="Also show “Chat on WhatsApp”"
            checked={content.whatsappButton}
            onChange={(checked) => {
              onChange({ ...content, whatsappButton: checked });
            }}
          />
        </div>
      );
    case 'map':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <TextField
            label="Address"
            value={text(content.address)}
            maxLength={300}
            hint="Empty: the address in your Business Brain."
            onChange={(e) => {
              onChange({ ...content, address: e.target.value });
            }}
          />
        </div>
      );
    case 'contact_details':
      return (
        <div className="space-y-3">
          <TextField
            label="Heading"
            value={text(content.heading)}
            maxLength={120}
            onChange={(e) => {
              onChange({ ...content, heading: e.target.value });
            }}
          />
          <Checkbox
            label="Use the phone, email, address and hours in my Business Brain"
            checked={content.fromBrain}
            onChange={(checked) => {
              onChange({ ...content, fromBrain: checked });
            }}
          />
          {content.fromBrain ? null : (
            <>
              <TextField
                label="Phone"
                value={text(content.phone)}
                maxLength={30}
                onChange={(e) => {
                  onChange({ ...content, phone: e.target.value });
                }}
              />
              <TextField
                label="Email"
                value={text(content.email)}
                onChange={(e) => {
                  onChange({ ...content, email: e.target.value });
                }}
              />
              <TextAreaField
                label="Address"
                value={text(content.address)}
                maxLength={300}
                onChange={(e) => {
                  onChange({ ...content, address: e.target.value });
                }}
              />
              <TextAreaField
                label="Opening hours"
                value={text(content.hours)}
                maxLength={300}
                onChange={(e) => {
                  onChange({ ...content, hours: e.target.value });
                }}
              />
            </>
          )}
        </div>
      );
  }
}
