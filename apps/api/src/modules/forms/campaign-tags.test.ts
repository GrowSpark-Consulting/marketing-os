/** Reading our UTM tags from an address: what counts as one of our IDs, and what does not. */
import { describe, expect, it } from 'vitest';
import { readCampaignTags } from './campaign-tags.js';

const CAMPAIGN = '01950000-0000-7000-8000-0000000000c1';
const AD = '01950000-0000-7000-8000-0000000000a1';
const OTHER = '01950000-0000-7000-8000-0000000000c2';
const PAGE = 'https://sunrise.example.com/check-up';
const both = { campaignId: CAMPAIGN, adId: AD };
const none = { campaignId: null, adId: null };

describe('readCampaignTags', () => {
  it.each([
    [
      'the address of an ad',
      `${PAGE}?utm_source=facebook&utm_medium=paid&utm_campaign=${CAMPAIGN}&utm_content=${AD}`,
      both,
    ],
    [
      'with parameters of the address and of Facebook around it',
      `${PAGE}?ref=a%20b&x=1+2&utm_campaign=${CAMPAIGN}&utm_content=${AD}&fbclid=IwAR0_x-1`,
      both,
    ],
    [
      'with a source and a medium the address had before',
      `${PAGE}?utm_source=newsletter&utm_medium=mine&utm_campaign=${CAMPAIGN}&utm_content=${AD}`,
      both,
    ],
    ['with a fragment', `${PAGE}?utm_campaign=${CAMPAIGN}&utm_content=${AD}#book?x=1`, both],
    [
      'encoded, in capitals',
      `${PAGE}?utm_campaign=${CAMPAIGN.toUpperCase().replaceAll('-', '%2D')}&utm%5Fcontent=%20${AD}+`,
      both,
    ],
    [
      'an external campaign, our ad',
      `${PAGE}?utm_campaign=January&utm_content=${AD}`,
      { campaignId: null, adId: AD },
    ],
    [
      'our campaign, an external ad',
      `${PAGE}?utm_campaign=${CAMPAIGN}&utm_content=120210000000000001`,
      { campaignId: CAMPAIGN, adId: null },
    ],
    [
      'a campaign without an ad',
      `${PAGE}?utm_campaign=${CAMPAIGN}`,
      { campaignId: CAMPAIGN, adId: null },
    ],
    [
      'the same ID twice',
      `${PAGE}?utm_campaign=${CAMPAIGN}&utm_campaign=${CAMPAIGN}&utm_content=${AD}`,
      both,
    ],
    [
      'an external value and our ID under one name',
      `${PAGE}?utm_campaign=January&utm_campaign=${CAMPAIGN}&utm_content=${AD}`,
      both,
    ],
    [
      'two different IDs under one name',
      `${PAGE}?utm_campaign=${CAMPAIGN}&utm_campaign=${OTHER}&utm_content=${AD}`,
      { campaignId: null, adId: AD },
    ],
  ])('%s', (_, url, expected) => {
    expect(readCampaignTags(url)).toEqual(expected);
  });

  it.each([
    ['no query', PAGE],
    ['no tags', `${PAGE}?ref=mine`],
    ['empty tags', `${PAGE}?utm_campaign=&utm_content`],
    ['tags in the fragment only', `${PAGE}#utm_campaign=${CAMPAIGN}&utm_content=${AD}`],
    ['external tags', `${PAGE}?utm_campaign=January&utm_content=blue-banner`],
    [
      'IDs of another kind',
      `${PAGE}?utm_campaign=6f1c1f0e-0d43-4c9e-9b0a-0c9d5a1b2c3d&utm_content=1`,
    ],
    ['more than an ID', `${PAGE}?utm_campaign=${CAMPAIGN}'--&utm_content=${AD},${OTHER}`],
    ['other names', `${PAGE}?UTM_CAMPAIGN=${CAMPAIGN}&utm_campaign[]=${CAMPAIGN}`],
    ['broken encoding', `${PAGE}?utm_campaign=%E0%A4%A&utm_content=%`],
    ['not an address', 'utm_campaign'],
    ['an empty address', ''],
    ['a path only', `/check-up?utm_campaign=${CAMPAIGN}`],
    ['an endless address', `${PAGE}?utm_campaign=${CAMPAIGN}&x=${'a'.repeat(9000)}`],
  ])('finds nothing in %s', (_, url) => {
    expect(readCampaignTags(url)).toEqual(none);
  });
});
