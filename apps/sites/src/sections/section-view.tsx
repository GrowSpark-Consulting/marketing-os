/**
 * The twelve section types (contracts `sections.ts`) as mobile-first presentation components. Structured content only:
 * every value is text, a checked link or a picture address, so nothing is set as HTML.
 */
import type { PublishedPage, PublishedSectionContent, SiteSnapshot } from '@marketing-os/contracts';
import { FeatureIcon, WhatsappIcon } from '../components/icons';
import { Picture } from '../components/picture';
import { RichText } from '../components/rich-text';
import { SiteLink } from '../components/site-link';
import { whatsappUrl } from '../lib/pages';
import { ContactForm } from './contact-form';

type Content<T extends PublishedSectionContent['type']> = Extract<
  PublishedSectionContent,
  { type: T }
>;

export interface SectionContext {
  snapshot: SiteSnapshot;
  page: PublishedPage;
  /** The first section of a page carries the page's one `<h1>` when it is a banner. */
  first: boolean;
}

function Shell({
  type,
  background = 'plain',
  children,
}: {
  type: string;
  background?: 'plain' | 'muted' | 'brand';
  children: React.ReactNode;
}) {
  return (
    <section className={`s-section s-${type.replace('_', '-')} s-bg-${background}`}>
      <div className="s-container">{children}</div>
    </section>
  );
}

function Heading({ text, sub }: { text: string | undefined; sub?: string | undefined }) {
  if ((text ?? '') === '' && (sub ?? '') === '') return null;
  return (
    <header className="s-section-head">
      {(text ?? '') !== '' && <h2>{text}</h2>}
      {(sub ?? '') !== '' && <p className="s-lead">{sub}</p>}
    </header>
  );
}

function Hero({ content, first }: { content: Content<'hero'>; first: boolean }) {
  const Title = first ? 'h1' : 'h2';
  const buttons = [content.primaryButton, content.secondaryButton];
  return (
    <section className={`s-section s-hero s-hero-${content.layout.replace('_', '-')}`}>
      {content.image !== null && content.layout === 'image_background' && (
        <Picture image={content.image} className="s-hero-bg" sizes="100vw" eager={first} />
      )}
      <div className="s-container s-hero-inner">
        <div className="s-hero-text">
          <Title>{content.heading}</Title>
          {(content.subheading ?? '') !== '' && <p className="s-lead">{content.subheading}</p>}
          {buttons.some((button) => button !== null) && (
            <div className="s-buttons">
              {buttons.map((button, index) =>
                button === null ? null : (
                  <SiteLink
                    key={index}
                    href={button.href}
                    className={index === 0 ? 's-button' : 's-button s-button-secondary'}
                  >
                    {button.label}
                  </SiteLink>
                ),
              )}
            </div>
          )}
        </div>
        {content.image !== null && content.layout !== 'image_background' && (
          <Picture
            image={content.image}
            className="s-hero-image"
            sizes="(min-width: 768px) 50vw, 100vw"
            eager={first}
          />
        )}
      </div>
    </section>
  );
}

function Features({ content }: { content: Content<'features'> }) {
  return (
    <Shell type="features" background={content.background}>
      <Heading text={content.heading} sub={content.subheading} />
      <ul className={`s-grid s-cols-${String(content.columns)}`}>
        {content.items.map((item, index) => (
          <li key={index} className="s-card">
            {item.icon !== null && <FeatureIcon name={item.icon} />}
            <h3>{item.title}</h3>
            {(item.text ?? '') !== '' && <p>{item.text}</p>}
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Services({ content }: { content: Content<'services'> }) {
  return (
    <Shell type="services" background={content.background}>
      <Heading text={content.heading} sub={content.subheading} />
      <ul className={`s-grid s-cols-${String(content.columns)}`}>
        {content.items.map((item, index) => (
          <li key={index} className="s-card">
            {item.image !== null && (
              <Picture
                image={item.image}
                className="s-card-image"
                sizes={`(min-width: 768px) ${String(Math.round(100 / content.columns))}vw, 100vw`}
              />
            )}
            <h3>{item.title}</h3>
            {(item.price ?? '') !== '' && <p className="s-price">{item.price}</p>}
            {(item.text ?? '') !== '' && <p>{item.text}</p>}
            {item.link !== null && (
              <SiteLink href={item.link.href} className="s-text-link">
                {item.link.label}
              </SiteLink>
            )}
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Testimonials({ content }: { content: Content<'testimonials'> }) {
  return (
    <Shell type="testimonials" background={content.background}>
      <Heading text={content.heading} />
      <ul className="s-grid s-cols-3">
        {content.items.map((item, index) => (
          <li key={index} className="s-card">
            <figure>
              {item.rating !== null && (
                <p className="s-rating" aria-label={`${String(item.rating)} out of 5`}>
                  {'★'.repeat(item.rating)}
                  <span aria-hidden="true" className="s-rating-empty">
                    {'★'.repeat(5 - item.rating)}
                  </span>
                </p>
              )}
              <blockquote>{item.quote}</blockquote>
              <figcaption className="s-person">
                {item.photo !== null && (
                  <Picture image={item.photo} className="s-avatar" sizes="48px" />
                )}
                <span>
                  <strong>{item.name}</strong>
                  {(item.detail ?? '') !== '' && <span className="s-muted">{item.detail}</span>}
                </span>
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Pricing({ content }: { content: Content<'pricing'> }) {
  return (
    <Shell type="pricing" background={content.background}>
      <Heading text={content.heading} sub={content.subheading} />
      <ul className={`s-grid s-cols-${String(Math.min(content.items.length, 3))}`}>
        {content.items.map((item, index) => (
          <li key={index} className={item.highlighted ? 's-card s-card-highlighted' : 's-card'}>
            <h3>{item.name}</h3>
            <p className="s-price">
              {item.price}
              {(item.period ?? '') !== '' && <span className="s-muted"> {item.period}</span>}
            </p>
            {(item.description ?? '') !== '' && <p>{item.description}</p>}
            {item.features.length > 0 && (
              <ul className="s-checklist">
                {item.features.map((feature, featureIndex) => (
                  <li key={featureIndex}>{feature}</li>
                ))}
              </ul>
            )}
            {item.button !== null && (
              <SiteLink href={item.button.href} className="s-button">
                {item.button.label}
              </SiteLink>
            )}
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Faq({ content }: { content: Content<'faq'> }) {
  return (
    <Shell type="faq" background={content.background}>
      <Heading text={content.heading} />
      <div className="s-faq-list">
        {content.items.map((item, index) => (
          <details key={index} className="s-faq-item">
            <summary>{item.question}</summary>
            <RichText blocks={item.answer} />
          </details>
        ))}
      </div>
    </Shell>
  );
}

function Gallery({ content }: { content: Content<'gallery'> }) {
  return (
    <Shell type="gallery" background={content.background}>
      <Heading text={content.heading} />
      <ul className={`s-gallery s-gallery-${content.layout} s-cols-${String(content.columns)}`}>
        {content.images.map((item, index) => (
          <li key={index}>
            <figure>
              <Picture
                image={item.image}
                sizes={`(min-width: 768px) ${String(Math.round(100 / content.columns))}vw, 50vw`}
              />
              {(item.caption ?? '') !== '' && <figcaption>{item.caption}</figcaption>}
            </figure>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function Cta({ content, context }: { content: Content<'cta'>; context: SectionContext }) {
  const number = context.snapshot.site.whatsappNumber;
  return (
    <Shell type="cta" background={content.background}>
      <div className="s-cta-inner">
        <h2>{content.heading}</h2>
        {(content.text ?? '') !== '' && <p className="s-lead">{content.text}</p>}
        <div className="s-buttons">
          <SiteLink href={content.button.href} className="s-button">
            {content.button.label}
          </SiteLink>
          {content.whatsappButton && number !== null && (
            <a
              className="s-button s-button-whatsapp"
              href={whatsappUrl(number, context.page.whatsappMessage)}
              rel="noopener noreferrer"
              data-track="whatsapp"
            >
              <WhatsappIcon />
              Chat on WhatsApp
            </a>
          )}
        </div>
      </div>
    </Shell>
  );
}

function MapSection({ content, context }: { content: Content<'map'>; context: SectionContext }) {
  const address =
    (content.address ?? '') !== '' ? content.address : context.snapshot.business.address;
  if (address === undefined || address === null || address.trim() === '') return null;
  const query = encodeURIComponent(address.replace(/\s+/g, ' ').trim());
  return (
    <Shell type="map">
      <Heading text={content.heading} />
      <div className="s-map">
        <iframe
          title={`Map of ${address}`}
          src={`https://maps.google.com/maps?q=${query}&z=${String(content.zoom)}&output=embed`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-popups"
        />
      </div>
      <p>
        <a
          className="s-text-link"
          href={`https://www.google.com/maps/search/?api=1&query=${query}`}
          rel="noopener noreferrer"
        >
          Open in Maps
        </a>
      </p>
    </Shell>
  );
}

function ContactDetails({
  content,
  context,
}: {
  content: Content<'contact_details'>;
  context: SectionContext;
}) {
  const business = context.snapshot.business;
  const details = content.fromBrain
    ? {
        phone: business.phone,
        email: business.email,
        address: business.address,
        hours: business.hours,
      }
    : {
        phone: content.phone ?? null,
        email: content.email ?? null,
        address: content.address ?? null,
        hours: content.hours ?? null,
      };
  const number = context.snapshot.site.whatsappNumber;
  const tel = details.phone?.replace(/[^\d+]/g, '') ?? '';
  return (
    <Shell type="contact_details" background={content.background}>
      <Heading text={content.heading} />
      <dl className="s-details">
        {details.phone !== null && details.phone !== '' && (
          <div>
            <dt>Phone</dt>
            <dd>{tel === '' ? details.phone : <a href={`tel:${tel}`}>{details.phone}</a>}</dd>
          </div>
        )}
        {details.email !== null && details.email !== '' && (
          <div>
            <dt>Email</dt>
            <dd>
              <a href={`mailto:${details.email}`}>{details.email}</a>
            </dd>
          </div>
        )}
        {details.address !== null && details.address !== '' && (
          <div>
            <dt>Address</dt>
            <dd className="s-pre">{details.address}</dd>
          </div>
        )}
        {details.hours !== null && details.hours !== '' && (
          <div>
            <dt>Opening hours</dt>
            <dd className="s-pre">{details.hours}</dd>
          </div>
        )}
        {content.showWhatsapp && number !== null && (
          <div>
            <dt>WhatsApp</dt>
            <dd>
              <a
                href={whatsappUrl(number, context.page.whatsappMessage)}
                rel="noopener noreferrer"
                data-track="whatsapp"
              >
                Chat with us
              </a>
            </dd>
          </div>
        )}
      </dl>
    </Shell>
  );
}

function ContactFormSection({
  content,
  context,
}: {
  content: Content<'contact_form'>;
  context: SectionContext;
}) {
  const form = context.snapshot.forms.find((candidate) => candidate.id === content.formId);
  if (form === undefined) return null;
  const number = context.snapshot.site.whatsappNumber;
  return (
    <Shell type="contact_form" background={content.background}>
      <Heading text={content.heading} sub={content.subheading} />
      <ContactForm
        form={form}
        apiOrigin={context.snapshot.apiOrigin}
        whatsappHref={
          form.continueOnWhatsapp === null || number === null
            ? null
            : whatsappUrl(number, form.continueOnWhatsapp.message)
        }
      />
    </Shell>
  );
}

export function SectionView({
  content,
  context,
}: {
  content: PublishedSectionContent;
  context: SectionContext;
}) {
  switch (content.type) {
    case 'hero':
      return <Hero content={content} first={context.first} />;
    case 'text':
      return (
        <Shell type="text" background={content.background}>
          <Heading text={content.heading} />
          <RichText blocks={content.body} />
        </Shell>
      );
    case 'features':
      return <Features content={content} />;
    case 'services':
      return <Services content={content} />;
    case 'testimonials':
      return <Testimonials content={content} />;
    case 'pricing':
      return <Pricing content={content} />;
    case 'faq':
      return <Faq content={content} />;
    case 'gallery':
      return <Gallery content={content} />;
    case 'contact_form':
      return <ContactFormSection content={content} context={context} />;
    case 'cta':
      return <Cta content={content} context={context} />;
    case 'map':
      return <MapSection content={content} context={context} />;
    case 'contact_details':
      return <ContactDetails content={content} context={context} />;
  }
}
