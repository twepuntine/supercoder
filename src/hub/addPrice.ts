import { input } from '@inquirer/prompts';
import chalk from 'chalk';
import { writePriceOverride, type ModelPrice } from '../metrics/pricing.js';

const numOrBlank = (v: string) => (v.trim() === '' || (Number.isFinite(Number(v)) && Number(v) >= 0) ? true : 'A number in USD per 1M tokens, or blank');
const toNum = (v: string): number | null => (v.trim() === '' ? null : Number(v));

/** Ask for a model's prices and write them to the user's override file. */
export async function addPriceFlow(model: string, overridePath: string): Promise<ModelPrice> {
  process.stdout.write(chalk.dim(` Prices for ${model}, in USD per 1 million tokens (blank = unknown)\n`));
  const inputUsd = await input({ message: 'input', validate: numOrBlank });
  const outputUsd = await input({ message: 'output', validate: numOrBlank });
  const cacheRead = await input({ message: 'cached input (blank = 10% of input)', validate: numOrBlank });
  const cacheWrite = await input({ message: 'cache write (blank = 0 for non-Claude models)', validate: numOrBlank });
  const price: ModelPrice = {
    input: toNum(inputUsd),
    output: toNum(outputUsd),
    cacheRead: toNum(cacheRead),
    cacheWrite: toNum(cacheWrite),
    contextWindow: null,
  };
  writePriceOverride(overridePath, model, price);
  process.stdout.write(chalk.dim(` Saved to ${overridePath}\n`));
  return price;
}
