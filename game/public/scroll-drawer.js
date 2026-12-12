const INLINE_MAX_BYTES = 3 * 1024 * 1024;
const UPLOAD_SESSION_MAX_BYTES = 150 * 1024 * 1024;
function parseAddressDomain(rawAddr) {
    const raw = String(rawAddr || '').trim();
    const match = raw.match(/<([^>]+)>/);
    const email = (match?.[1] ?? raw).trim();
    const at = email.lastIndexOf('@');
    if (at < 0)
        return { email: '', domain: '' };
    return { email, domain: email.slice(at + 1).trim().toLowerCase() };
}
function sameOrgDomain(domain, ownerDomain) {
    const own = ownerDomain.trim().toLowerCase();
    if (!domain || !own)
        return false;
    return domain === own || domain.endsWith(`.${own}`);
}
export function formatScrollSize(sizeBytes) {
    const safe = Math.max(0, Number.isFinite(sizeBytes) ? sizeBytes : 0);
    if (safe < 1024)
        return `${Math.round(safe)} B`;
    if (safe < 1024 * 1024)
        return `${(safe / 1024).toFixed(1)} KB`;
    return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}
export function detectIworkKind(name, mimeType = '') {
    const lower = name.trim().toLowerCase();
    if (lower.endsWith('.pages'))
        return 'pages';
    if (lower.endsWith('.numbers'))
        return 'numbers';
    if (lower.endsWith('.key'))
        return 'key';
    const mime = mimeType.trim().toLowerCase();
    if (mime.includes('apple.pages') || mime.includes('iwork-pages'))
        return 'pages';
    if (mime.includes('apple.numbers') || mime.includes('iwork-numbers'))
        return 'numbers';
    if (mime.includes('apple.keynote') || mime.includes('iwork-keynote'))
        return 'key';
    return null;
}
export function classifyScrollDisplay(scroll) {
    const rawSize = Number(scroll.sizeBytes ?? scroll.size_bytes ?? 0);
    const sizeBytes = Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : 0;
    const policy = sizeBytes <= INLINE_MAX_BYTES
        ? 'inline'
        : sizeBytes <= UPLOAD_SESSION_MAX_BYTES
            ? 'upload_session'
            : 'share_link';
    const mimeType = scroll.mimeType ?? scroll.mime_type ?? '';
    const iworkKind = detectIworkKind(scroll.name, mimeType);
    return {
        fileId: scroll.fileId ?? scroll.file_id ?? scroll.name,
        provider: scroll.provider || 'local',
        name: scroll.name,
        sizeBytes,
        sizeLabel: formatScrollSize(sizeBytes),
        policy,
        iworkKind,
        iworkBadge: iworkKind ? `iWork .${iworkKind} Scroll` : null,
        sharedExternal: Boolean(scroll.sharedExternal ?? scroll.shared_external),
    };
}
export function collectExternalRecipients(recipients = [], ownerDomain = '') {
    if (!ownerDomain.trim())
        return [];
    const out = [];
    for (const raw of recipients) {
        const parsed = parseAddressDomain(raw);
        if (parsed.domain && !sameOrgDomain(parsed.domain, ownerDomain)) {
            out.push(parsed.email);
        }
    }
    return out;
}
export function hasExternalLeakRisk(scroll, recipients = [], ownerDomain = '') {
    const externalRecipients = collectExternalRecipients(recipients, ownerDomain);
    if (externalRecipients.length === 0)
        return false;
    const sharedExternal = Boolean(scroll.sharedExternal ?? scroll.shared_external);
    return sharedExternal || externalRecipients.length > 0;
}
function makeEl(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}
export function mountScrollDrawer(container, data, callbacks) {
    if (!container)
        return;
    const doc = container.ownerDocument ?? document;
    const recipients = data.recipients ?? [];
    const ownerDomain = data.ownerDomain ?? '';
    const externalRecipients = collectExternalRecipients(recipients, ownerDomain);
    const root = makeEl(doc, 'section', 'arena-scroll-drawer');
    const head = makeEl(doc, 'div', 'pane-head');
    head.append(makeEl(doc, 'h2', '', 'Drive & iWork Scroll Drawer'));
    head.append(makeEl(doc, 'span', 'pill', `${data.scrolls.length} scrolls`));
    root.append(head);
    const riskyScrolls = data.scrolls.filter((sc) => hasExternalLeakRisk(sc, recipients, ownerDomain));
    if (riskyScrolls.length > 0) {
        const sharedExternallyCount = riskyScrolls.filter((sc) => Boolean(sc.sharedExternal ?? sc.shared_external)).length;
        const banner = makeEl(doc, 'div', 'alert-banner', `External-Recipient Leak Warning: ${externalRecipients.join(', ')} outside ${ownerDomain || 'owner domain'} (${sharedExternallyCount} externally shared scroll(s)). Confirm before Wax Seal release.`);
        banner.setAttribute('role', 'alert');
        root.append(banner);
    }
    const list = makeEl(doc, 'div', 'scroll-list');
    if (data.scrolls.length === 0) {
        list.append(makeEl(doc, 'p', 'sub', 'No Drive or iWork scrolls synced yet.'));
    }
    else {
        for (const scroll of data.scrolls) {
            const info = classifyScrollDisplay(scroll);
            const leakRisk = hasExternalLeakRisk(scroll, recipients, ownerDomain);
            const card = makeEl(doc, 'div', 'hand-card');
            const cardHead = makeEl(doc, 'div', 'pane-head');
            cardHead.append(makeEl(doc, 'strong', '', info.name));
            const badges = makeEl(doc, 'div', 'chip-row');
            badges.append(makeEl(doc, 'span', 'pill', info.provider));
            badges.append(makeEl(doc, 'span', 'pill', `${info.sizeLabel} | ${info.policy}`));
            if (info.iworkBadge) {
                badges.append(makeEl(doc, 'span', 'pill shield', info.iworkBadge));
            }
            if (info.sharedExternal) {
                badges.append(makeEl(doc, 'span', 'pill warn', 'External share'));
            }
            if (leakRisk) {
                badges.append(makeEl(doc, 'span', 'pill warn', 'Leak Warning'));
            }
            cardHead.append(badges);
            card.append(cardHead);
            const stageBtn = makeEl(doc, 'button', 'btn-primary', 'Stage Scroll Proposal');
            stageBtn.type = 'button';
            stageBtn.setAttribute('aria-label', `Stage Scroll Proposal for ${info.name} (${info.policy})`);
            stageBtn.addEventListener('click', () => callbacks.onAttachScroll(scroll));
            card.append(stageBtn);
            list.append(card);
        }
    }
    root.append(list);
    container.replaceChildren(root);
}
