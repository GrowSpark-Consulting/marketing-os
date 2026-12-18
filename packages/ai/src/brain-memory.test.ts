import { brainFieldDefinition } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { BRAIN_CHUNK_MAX_CHARS, chunkText, contentHash, fieldText } from './brain-memory.js';
import { FAKE_EMBEDDING_DIMENSIONS, fakeEmbedding } from './fake-provider.js';

describe('brain memory text', () => {
  it('writes choices with their labels and lists joined', () => {
    expect(fieldText(brainFieldDefinition('profile.industry'), 'clinic_health')).toBe(
      'Industry: Clinic or health care',
    );
    expect(fieldText(brainFieldDefinition('tone.voice'), ['friendly', 'premium'])).toBe(
      'Tone of voice: Friendly, Premium',
    );
    expect(fieldText(brainFieldDefinition('website.metaPixel'), false)).toBe(
      'Meta Pixel installed: No',
    );
  });

  it('keeps short text whole and splits long text at spaces, within the limit', () => {
    expect(chunkText('  one piece  ')).toEqual(['one piece']);
    const long = Array.from({ length: 600 }, (_, i) => `word${String(i)}`).join(' ');
    const pieces = chunkText(long);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(BRAIN_CHUNK_MAX_CHARS);
    expect(pieces.join(' ')).toBe(long);
    expect(chunkText('x'.repeat(3001))).toEqual(['x'.repeat(1500), 'x'.repeat(1500), 'x']);
  });

  it('hashes content with SHA-256', () => {
    expect(contentHash('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('fake embeddings', () => {
  const cosine = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);

  it('are deterministic unit vectors of the real size', () => {
    const vector = fakeEmbedding('Puncture repair in Chennai');
    expect(vector).toHaveLength(FAKE_EMBEDDING_DIMENSIONS);
    expect(cosine(vector, vector)).toBeCloseTo(1, 10);
    expect(fakeEmbedding('Puncture repair in Chennai')).toEqual(vector);
    expect(cosine(fakeEmbedding(''), fakeEmbedding(''))).toBeCloseTo(1, 10);
  });

  it('put texts that share words closer than texts that do not', () => {
    const query = fakeEmbedding('bicycle repair');
    expect(cosine(query, fakeEmbedding('We repair every bicycle'))).toBeGreaterThan(
      cosine(query, fakeEmbedding('Fresh flowers delivered')),
    );
  });
});
