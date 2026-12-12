// SPDX-License-Identifier: Apache-2.0
// Lazy-loaded Style Quest & Deck Thinning arena: 2-minute persona calibration
// (brevity, warmth, directness, active initiatives) + Weekly Prune & Purge (+50 Clarity XP).

export interface PersonaInput {
  readonly brevity?: number;
  readonly warmth?: number;
  readonly directness?: number;
  readonly initiatives?: readonly string[];
  readonly initiativesMd?: string;
  readonly initiatives_md?: string;
  readonly styleAttunementPct?: number;
  readonly style_attunement_pct?: number;
  readonly styleSummary?: string;
  readonly style_md?: string;
}

export interface PersonaModel {
  readonly brevity: number;
  readonly warmth: number;
  readonly directness: number;
  readonly initiatives: readonly string[];
  readonly styleAttunementPct: number;
  readonly styleSummary: string;
}

export interface NoiseSender {
  readonly addr: string;
  readonly count: number;
  readonly subject: string;
}

export interface CullProgressSummary {
  readonly purityPct: number;
  readonly remainingNoiseCount: number;
  readonly remainingMessages: number;
  readonly culledCount: number;
  readonly earnedClarityXp: number;
  readonly potentialClarityXp: number;
}

export interface StyleQuestData {
  readonly persona: PersonaInput;
  readonly deckPurityPct: number;
  readonly noiseSenders: readonly NoiseSender[];
}

export interface StyleQuestCallbacks {
  readonly onSavePersona: (persona: PersonaModel) => void;
  readonly onCullSender: (addr: string) => void;
}

export const CULL_CLARITY_XP = 50;

const BREVITY_LABELS = ['Ultra-brief', 'Concise', 'Balanced', 'Detailed', 'Comprehensive'] as const;
const WARMTH_LABELS = ['Crisp', 'Professional', 'Balanced', 'Warm', 'Personal'] as const;
const DIRECTNESS_LABELS = ['Gentle', 'Diplomatic', 'Balanced', 'Direct', 'Decisive'] as const;

function clampScale(value: number | undefined, fallback = 3): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(5, Math.round(n)));
}

function clampPct(value: number | undefined, fallback = 80): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function parseInitiatives(input?: PersonaInput | null): string[] {
  if (!input) return [];
  if (Array.isArray(input.initiatives)) {
    return input.initiatives.map((s) => String(s).trim()).filter((s) => s.length > 0);
  }
  const md = input.initiativesMd ?? input.initiatives_md ?? '';
  if (!md) return [];
  return md
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter((line) => line.length > 0);
}

/** Normalizes persona inputs into clamped 1..5 style axes, initiatives, and attunement %. */
export function normalizePersona(input?: PersonaInput | null): PersonaModel {
  const brevity = clampScale(input?.brevity, 3);
  const warmth = clampScale(input?.warmth, 3);
  const directness = clampScale(input?.directness, 3);
  const initiatives = parseInitiatives(input);
  const styleAttunementPct = clampPct(input?.styleAttunementPct ?? input?.style_attunement_pct, 80);
  const styleSummary = formatStyleSummary({
    brevity,
    warmth,
    directness,
    initiatives,
    styleAttunementPct,
  });
  return { brevity, warmth, directness, initiatives, styleAttunementPct, styleSummary };
}

/** Formats a single-line summary of the owner's brevity, warmth, directness, and initiatives. */
export function formatStyleSummary(persona: PersonaInput): string {
  const brevity = clampScale(persona.brevity, 3);
  const warmth = clampScale(persona.warmth, 3);
  const directness = clampScale(persona.directness, 3);
  const initiatives = parseInitiatives(persona);
  const attunement = clampPct(persona.styleAttunementPct ?? persona.style_attunement_pct, 80);
  const bLabel = BREVITY_LABELS[brevity - 1] ?? 'Balanced';
  const wLabel = WARMTH_LABELS[warmth - 1] ?? 'Balanced';
  const dLabel = DIRECTNESS_LABELS[directness - 1] ?? 'Balanced';
  return `Brevity ${brevity}/5 (${bLabel}) | Warmth ${warmth}/5 (${wLabel}) | Directness ${directness}/5 (${dLabel}) | ${initiatives.length} initiatives | Attunement ${attunement}%`;
}

/** Computes Deck Purity progress and Clarity XP (+50 per culled noise sender). */
export function computeCullProgress(
  deckPurityPct: number,
  noiseSenders: readonly NoiseSender[],
  culledAddrs: readonly string[] = [],
): CullProgressSummary {
  const culledSet = new Set(culledAddrs.map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0));
  const remaining = noiseSenders.filter((s) => !culledSet.has(s.addr.trim().toLowerCase()));
  const matchedCulled = noiseSenders.length - remaining.length;
  const basePurity = clampPct(deckPurityPct, 0);
  const ratio = noiseSenders.length > 0 ? Math.min(1, matchedCulled / noiseSenders.length) : 0;
  const purityPct = matchedCulled > 0 ? Math.round(basePurity + (100 - basePurity) * ratio) : basePurity;
  const remainingMessages = remaining.reduce((sum, s) => sum + Math.max(0, Number(s.count) || 0), 0);
  return {
    purityPct,
    remainingNoiseCount: remaining.length,
    remainingMessages,
    culledCount: matchedCulled,
    earnedClarityXp: matchedCulled * CULL_CLARITY_XP,
    potentialClarityXp: remaining.length * CULL_CLARITY_XP,
  };
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Mounts the 2-minute Style Quest and Weekly Prune & Purge arena using safe DOM APIs only. */
export function mountStyleQuest(
  container: HTMLElement,
  data: StyleQuestData,
  callbacks: StyleQuestCallbacks,
): void {
  if (!container) return;
  const doc = container.ownerDocument ?? document;
  const initial = normalizePersona(data.persona);

  let brevity = initial.brevity;
  let warmth = initial.warmth;
  let directness = initial.directness;
  let initiatives = [...initial.initiatives];
  const styleAttunementPct = initial.styleAttunementPct;
  const culledAddrs = new Set<string>();

  const buildDraftPersona = (): PersonaModel =>
    normalizePersona({
      brevity,
      warmth,
      directness,
      initiatives,
      styleAttunementPct,
    });

  const root = makeEl(doc, 'section', 'arena-style-quest');

  const questBox = makeEl(doc, 'div', 'panel-box');
  const questHead = makeEl(doc, 'div', 'pane-head');
  questHead.append(makeEl(doc, 'h2', '', '2-Minute Style & Initiatives Quest'));
  questHead.append(makeEl(doc, 'span', 'pill shield', `Style Attunement ${initial.styleAttunementPct}%`));
  questBox.append(questHead);

  const summaryEl = makeEl(doc, 'p', 'sub', initial.styleSummary);
  questBox.append(summaryEl);

  const addSlider = (label: string, initialValue: number, onChange: (next: number) => void) => {
    const row = makeEl(doc, 'div', 'hand-card');
    const valText = makeEl(doc, 'strong', '', `${label}: ${initialValue}/5`);
    const input = makeEl(doc, 'input', '');
    input.type = 'range';
    input.min = '1';
    input.max = '5';
    input.step = '1';
    input.value = String(initialValue);
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => {
      const nextVal = clampScale(Number(input.value), initialValue);
      onChange(nextVal);
      valText.textContent = `${label}: ${nextVal}/5`;
      summaryEl.textContent = buildDraftPersona().styleSummary;
    });
    row.append(valText, input);
    questBox.append(row);
  };

  addSlider('Brevity', brevity, (n) => {
    brevity = n;
  });
  addSlider('Warmth', warmth, (n) => {
    warmth = n;
  });
  addSlider('Directness', directness, (n) => {
    directness = n;
  });

  const initSection = makeEl(doc, 'div', 'panel-box');
  initSection.append(makeEl(doc, 'strong', '', 'Active Initiatives'));
  const initList = makeEl(doc, 'div', 'chip-row');

  const addRow = makeEl(doc, 'div', 'controls');
  const initInput = makeEl(doc, 'input', '');
  initInput.type = 'text';
  initInput.placeholder = 'Add active initiative (e.g. Q4 Launch)';
  initInput.setAttribute('aria-label', 'New initiative');
  const addInitBtn = makeEl(doc, 'button', 'btn-secondary', 'Add Initiative');
  addInitBtn.type = 'button';
  addRow.append(initInput, addInitBtn);
  initSection.append(initList, addRow);
  questBox.append(initSection);

  const saveBtn = makeEl(doc, 'button', 'btn-primary', 'Save Persona');
  saveBtn.type = 'button';
  saveBtn.addEventListener('click', () => callbacks.onSavePersona(buildDraftPersona()));
  questBox.append(saveBtn);
  root.append(questBox);

  const cullBox = makeEl(doc, 'div', 'panel-box');
  const cullHead = makeEl(doc, 'div', 'pane-head');
  cullHead.append(makeEl(doc, 'h2', '', 'Weekly Prune & Purge'));
  const cullPill = makeEl(doc, 'span', 'pill shield', '');
  cullHead.append(cullPill);
  cullBox.append(cullHead);

  const track = makeEl(doc, 'div', 'meter-track');
  const fill = makeEl(doc, 'div', 'meter-fill');
  track.append(fill);
  cullBox.append(track);

  const noiseList = makeEl(doc, 'div', 'hand-list');
  cullBox.append(noiseList);
  root.append(cullBox);

  const renderInitiatives = () => {
    summaryEl.textContent = buildDraftPersona().styleSummary;
    if (initiatives.length === 0) {
      initList.replaceChildren(makeEl(doc, 'span', 'sub', 'No active initiatives configured.'));
      return;
    }
    const chips: HTMLElement[] = [];
    for (let i = 0; i < initiatives.length; i += 1) {
      const title = initiatives[i] ?? '';
      const chip = makeEl(doc, 'span', 'badge', title);
      const rmBtn = makeEl(doc, 'button', 'btn-secondary', 'Remove');
      rmBtn.type = 'button';
      rmBtn.setAttribute('aria-label', `Remove initiative ${title}`);
      rmBtn.addEventListener('click', () => {
        initiatives = initiatives.filter((_, idx) => idx !== i);
        renderInitiatives();
      });
      chip.append(doc.createTextNode(' '), rmBtn);
      chips.push(chip);
    }
    initList.replaceChildren(...chips);
  };

  const renderNoise = () => {
    const cull = computeCullProgress(data.deckPurityPct, data.noiseSenders, [...culledAddrs]);
    cullPill.textContent = `Deck Purity ${cull.purityPct}% | +${cull.earnedClarityXp} XP earned`;
    fill.style.width = `${cull.purityPct}%`;

    const remainingSenders = data.noiseSenders.filter(
      (s) => !culledAddrs.has(s.addr.trim().toLowerCase()),
    );
    if (remainingSenders.length === 0) {
      noiseList.replaceChildren(makeEl(doc, 'p', 'sub', 'Deck purified. No repeating noise senders left.'));
      return;
    }
    const cards: HTMLElement[] = [];
    for (const sender of remainingSenders) {
      const card = makeEl(doc, 'div', 'hand-card');
      card.append(makeEl(doc, 'strong', '', sender.addr));
      card.append(makeEl(doc, 'div', 'sub', `${sender.count} messages | ${sender.subject}`));
      const cullBtn = makeEl(doc, 'button', 'btn-warn', `Cull (+${CULL_CLARITY_XP} Clarity XP)`);
      cullBtn.type = 'button';
      cullBtn.setAttribute('aria-label', `Cull ${sender.addr} for +${CULL_CLARITY_XP} Clarity XP`);
      cullBtn.addEventListener('click', () => {
        culledAddrs.add(sender.addr.trim().toLowerCase());
        callbacks.onCullSender(sender.addr);
        renderNoise();
      });
      card.append(cullBtn);
      cards.push(card);
    }
    noiseList.replaceChildren(...cards);
  };

  addInitBtn.addEventListener('click', () => {
    const next = initInput.value.trim();
    if (!next) return;
    initiatives = [...initiatives, next];
    initInput.value = '';
    renderInitiatives();
  });

  container.replaceChildren(root);
  renderInitiatives();
  renderNoise();
}
