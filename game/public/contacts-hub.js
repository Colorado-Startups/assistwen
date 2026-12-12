function domainFromAddr(addr) {
    const at = addr.lastIndexOf('@');
    return at >= 0 ? addr.slice(at + 1).trim().toLowerCase() : '';
}
export function normalizeHubContact(input) {
    const addr = (input.addr ?? input.email ?? '').trim();
    const displayName = (input.displayName ?? input.name ?? '').trim() || addr || 'Unknown Contact';
    const orgDomain = (input.orgDomain ?? input.org_domain ?? '').trim().toLowerCase() || domainFromAddr(addr);
    const rawTier = Number(input.vipTier ?? input.vip_tier ?? 0);
    const vipTier = Number.isFinite(rawTier) ? Math.max(0, Math.round(rawTier)) : 0;
    const rawCount = Number(input.replyCount ?? input.thread_count ?? 0);
    const replyCount = Number.isFinite(rawCount) ? Math.max(0, Math.round(rawCount)) : 0;
    const lastReplyAt = (input.lastReplyAt ?? input.last_reply_at ?? input.last_contact_at ?? '').trim();
    return {
        addr,
        displayName,
        orgDomain,
        vipTier,
        replyCount,
        lastReplyAt,
        responseSlaHours: input.responseSlaHours,
        notes: input.notes,
    };
}
export function formatVipTierBadge(vipTier) {
    if (vipTier >= 3)
        return 'VIP Tier 3';
    if (vipTier === 2)
        return 'VIP Tier 2';
    if (vipTier === 1)
        return 'VIP Tier 1';
    return 'Standard';
}
export function nextVipTier(currentTier) {
    return currentTier > 0 ? 0 : 1;
}
export function rankContactsForHub(contacts, options = {}) {
    const query = (options.query ?? '').trim().toLowerCase();
    const orgFilter = (options.orgDomain ?? '').trim().toLowerCase();
    const vipOnly = options.vipOnly === true;
    const normalized = contacts
        .map(normalizeHubContact)
        .filter((c) => c.addr.length > 0);
    const filtered = normalized.filter((c) => {
        if (vipOnly && c.vipTier <= 0)
            return false;
        if (orgFilter && c.orgDomain !== orgFilter)
            return false;
        if (query) {
            const hay = `${c.displayName} ${c.addr} ${c.orgDomain} ${c.notes ?? ''}`.toLowerCase();
            if (!hay.includes(query))
                return false;
        }
        return true;
    });
    filtered.sort((a, b) => {
        if (b.vipTier !== a.vipTier)
            return b.vipTier - a.vipTier;
        if (b.replyCount !== a.replyCount)
            return b.replyCount - a.replyCount;
        const aMs = a.lastReplyAt ? Date.parse(a.lastReplyAt) : 0;
        const bMs = b.lastReplyAt ? Date.parse(b.lastReplyAt) : 0;
        const safeA = Number.isFinite(aMs) ? aMs : 0;
        const safeB = Number.isFinite(bMs) ? bMs : 0;
        if (safeB !== safeA)
            return safeB - safeA;
        return a.displayName.localeCompare(b.displayName);
    });
    return filtered;
}
function makeEl(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}
export function mountContactsHub(container, data, callbacks) {
    if (!container)
        return;
    const doc = container.ownerDocument ?? document;
    let searchQuery = '';
    let vipOnly = false;
    const vipOverrides = new Map();
    const currentContacts = () => data.contacts.map((raw) => {
        const norm = normalizeHubContact(raw);
        const override = vipOverrides.get(norm.addr);
        return override === undefined ? norm : { ...norm, vipTier: override };
    });
    const root = makeEl(doc, 'section', 'arena-contacts-hub');
    const head = makeEl(doc, 'div', 'pane-head');
    head.append(makeEl(doc, 'h2', '', 'VIP Contacts Hub'));
    const countPill = makeEl(doc, 'span', 'pill shield', '');
    head.append(countPill);
    root.append(head);
    const filterRow = makeEl(doc, 'div', 'controls');
    const searchInput = makeEl(doc, 'input', '');
    searchInput.type = 'search';
    searchInput.placeholder = 'Filter by name, email, or domain';
    searchInput.setAttribute('aria-label', 'Filter contacts');
    const vipToggleBtn = makeEl(doc, 'button', 'btn-secondary', 'VIP Only');
    vipToggleBtn.type = 'button';
    vipToggleBtn.setAttribute('aria-pressed', 'false');
    filterRow.append(searchInput, vipToggleBtn);
    root.append(filterRow);
    const list = makeEl(doc, 'div', 'hand-list');
    root.append(list);
    const renderList = () => {
        const allNormalized = currentContacts()
            .map(normalizeHubContact)
            .filter((c) => c.addr.length > 0);
        const vipCount = allNormalized.filter((c) => c.vipTier > 0).length;
        countPill.textContent = `${vipCount} VIP / ${allNormalized.length} Total`;
        vipToggleBtn.textContent = vipOnly ? 'Showing VIP Only' : 'VIP Only';
        vipToggleBtn.setAttribute('aria-pressed', String(vipOnly));
        const ranked = rankContactsForHub(allNormalized, { query: searchQuery, vipOnly });
        if (ranked.length === 0) {
            list.replaceChildren(makeEl(doc, 'p', 'sub', 'No contacts match the active filter.'));
            return;
        }
        const cards = [];
        for (const contact of ranked) {
            const card = makeEl(doc, 'div', 'hand-card');
            const cardHead = makeEl(doc, 'div', 'pane-head');
            cardHead.append(makeEl(doc, 'strong', '', contact.displayName));
            const badgeCls = contact.vipTier > 0 ? 'pill shield' : 'pill';
            cardHead.append(makeEl(doc, 'span', badgeCls, formatVipTierBadge(contact.vipTier)));
            card.append(cardHead);
            card.append(makeEl(doc, 'div', 'meta', `${contact.addr} | ${contact.orgDomain || 'unknown domain'}`));
            const lastLabel = contact.lastReplyAt || 'No recent reply';
            card.append(makeEl(doc, 'div', 'sub', `Replies: ${contact.replyCount} | Last reply: ${lastLabel}`));
            const actions = makeEl(doc, 'div', 'action-bar');
            const nextTier = nextVipTier(contact.vipTier);
            const toggleLabel = contact.vipTier > 0 ? 'Remove VIP' : 'Promote VIP';
            const toggleBtn = makeEl(doc, 'button', contact.vipTier > 0 ? 'btn-secondary' : 'btn-primary', toggleLabel);
            toggleBtn.type = 'button';
            toggleBtn.setAttribute('aria-label', `${toggleLabel} for ${contact.displayName} (${contact.addr})`);
            toggleBtn.addEventListener('click', () => {
                vipOverrides.set(contact.addr, nextTier);
                callbacks.onToggleVip(contact.addr, nextTier);
                renderList();
            });
            actions.append(toggleBtn);
            if (callbacks.onFilterSender) {
                const filterBtn = makeEl(doc, 'button', 'btn-secondary', 'Filter Threads');
                filterBtn.type = 'button';
                filterBtn.setAttribute('aria-label', `Filter threads from ${contact.displayName} (${contact.addr})`);
                filterBtn.addEventListener('click', () => callbacks.onFilterSender?.(contact.addr));
                actions.append(filterBtn);
            }
            card.append(actions);
            cards.push(card);
        }
        list.replaceChildren(...cards);
    };
    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderList();
    });
    vipToggleBtn.addEventListener('click', () => {
        vipOnly = !vipOnly;
        renderList();
    });
    container.replaceChildren(root);
    renderList();
}
