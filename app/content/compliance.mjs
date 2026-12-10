import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';

const RULES = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'data', 'compliance.json'), 'utf8')
);

const ALL_BANNED = [
  ...(RULES.banned_words?.trading_directives || []),
  ...(RULES.banned_words?.price_predictions || []),
  ...(RULES.banned_words?.sensational || [])
];
const WARNING_WORDS = RULES.warning_words || [];

export const COMPLIANCE_DISCLAIMER = RULES.disclaimer;
export const COMPLIANCE_AI_BADGE = RULES.ai_badge;

/**
 * Scan a single sentence for banned investment-advice words or speculative warnings.
 */
export function checkSentenceCompliance(text) {
  const s = String(text || '');
  const banned = ALL_BANNED.filter((w) => s.includes(w));
  const warnings = WARNING_WORDS.filter((w) => s.includes(w));
  return {
    ok: banned.length === 0,
    banned,
    warnings
  };
}

/**
 * Truncate external quote to <= 50 chars per copyright & compliance guideline.
 */
export function truncateComplianceQuote(quote, maxLen = 50) {
  const clean = String(quote || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}
