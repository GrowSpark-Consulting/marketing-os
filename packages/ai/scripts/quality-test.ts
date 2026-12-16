/**
 * `pnpm ai:quality-test` (V1 plan 4.3): writes the five sample outputs Raja reviews before we rely on
 * a model. Each one uses the task's model from ai_model_defaults (data), like the real calls:
 * - a Meta ad (content.everyday)
 * - a blog intro (content.blog)
 * - a Tamil social post and a Hindi social post (content.everyday)
 * - a WhatsApp reply to a lead (messaging.reply)
 *
 * Runs only with OPENAI_API_KEY set; without it, it says so and exits cleanly (exit code 0). The
 * fake provider is never used here: its output says nothing about quality.
 *
 * Output: docs/ai-quality/<date>-<model set>.md (commit it for Raja). The prompts are written here,
 * for a made-up business; no client data. Platform cost: these calls are not charged to a business,
 * so they are not in ai_usage; each costs a fraction of a cent.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { createOpenAiProvider, openAiKeyConfigured } from '../src/openai-provider.js';

interface Sample {
  title: string;
  task: string;
  instructions: string;
  input: string;
}

const BUSINESS =
  'Kaveri Sweets, a family-run sweet shop and bakery in Mylapore, Chennai, open 8 am to 10 pm, ' +
  'known for Mysore pak, filter coffee and custom birthday cakes; delivery within 5 km.';

const SAMPLES: Sample[] = [
  {
    title: 'Meta ad (English)',
    task: 'content.everyday',
    instructions:
      'You write Meta (Facebook and Instagram) ads for small Indian businesses. Return a primary text ' +
      '(max 125 characters), a headline (max 40 characters) and a call to action. Plain text.',
    input: `${BUSINESS}\nGoal: more birthday cake orders this month. Offer: free message on the cake.`,
  },
  {
    title: 'Blog intro (English)',
    task: 'content.blog',
    instructions:
      'You write friendly, practical blog posts for small Indian businesses. Write only the intro: ' +
      'two short paragraphs, no heading.',
    input: `${BUSINESS}\nPost title: "How to choose the right birthday cake for a kids' party".`,
  },
  {
    title: 'Social post (Tamil)',
    task: 'content.everyday',
    instructions:
      'You write Instagram posts for small businesses in Tamil Nadu. Write in natural, everyday Tamil ' +
      'script (not transliterated), 3 to 4 short lines, with up to 3 relevant hashtags.',
    input: `${BUSINESS}\nPost: fresh Mysore pak for Pongal, pre-orders open.`,
  },
  {
    title: 'Social post (Hindi)',
    task: 'content.everyday',
    instructions:
      'You write Instagram posts for small Indian businesses. Write in natural, everyday Hindi ' +
      '(Devanagari), 3 to 4 short lines, with up to 3 relevant hashtags.',
    input: `${BUSINESS}\nPost: Diwali sweet boxes, corporate orders welcome.`,
  },
  {
    title: 'WhatsApp reply to a lead (English)',
    task: 'messaging.reply',
    instructions:
      'You reply on WhatsApp for a small business. Be warm and brief (max 3 sentences), answer the ' +
      'question, and ask one question that moves toward an order. No emojis overload: at most one.',
    input:
      `${BUSINESS}\nCustomer message: "Hi, do you make eggless cakes? Need one for Saturday evening, ` +
      'around 1 kg."',
  },
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

if (!openAiKeyConfigured()) {
  process.stdout.write(
    'OPENAI_API_KEY is not set: the AI quality test needs our real OpenAI key and was skipped.\n' +
      'Set OPENAI_API_KEY in .env and run `pnpm ai:quality-test` again.\n',
  );
  process.exit(0);
}

const config = loadConfig();
const database = createDatabase({ connectionString: config.databaseUrl });
try {
  const tasks = new Map((await database.platform.listAiTasks()).map((t) => [t.task, t]));
  const provider = createOpenAiProvider();
  const date = new Date().toISOString().slice(0, 10);
  const sections: string[] = [];
  const models = new Set<string>();
  for (const sample of SAMPLES) {
    const task = tasks.get(sample.task);
    if (task === undefined)
      throw new Error(`AI task ${sample.task} is missing from ai_feature_tiers.`);
    models.add(task.model);
    process.stdout.write(`${sample.title} (${task.model})… `);
    const started = Date.now();
    const result = await provider.generateText({
      model: task.model,
      instructions: sample.instructions,
      input: sample.input,
      maxOutputTokens: 600,
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    process.stdout.write(`done in ${seconds} s\n`);
    sections.push(
      [
        `## ${sample.title}`,
        '',
        `Task \`${sample.task}\`, model \`${task.model}\`, ${String(result.usage.inputTokens)} input / ` +
          `${String(result.usage.outputTokens)} output tokens, ${seconds} s.`,
        '',
        '**Instructions**',
        '',
        `> ${sample.instructions}`,
        '',
        '**Input**',
        '',
        `> ${sample.input.replace(/\n/g, '\n> ')}`,
        '',
        '**Output**',
        '',
        result.text.trim(),
        '',
        "**Raja's review:** ☐ good to use ☐ needs changes. Notes:",
        '',
      ].join('\n'),
    );
  }
  const file = join(root, 'docs', 'ai-quality', `${date}-quality-test.md`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    [
      `# AI quality test, ${date}`,
      '',
      `Generated by \`pnpm ai:quality-test\` (V1 plan 4.3) with ${[...models].map((m) => `\`${m}\``).join(', ')}.`,
      'For review by Raja: is each output good enough to show a client as a draft?',
      '',
      ...sections,
    ].join('\n'),
    'utf8',
  );
  process.stdout.write(`Saved ${file}\n`);
} finally {
  await database.close();
}
