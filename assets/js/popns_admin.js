const loginSection = document.querySelector('#admin_login');
const appSection = document.querySelector('#admin_app');
const loginForm = document.querySelector('#admin_login_form');
const loginError = document.querySelector('#admin_login_error');
const filtersForm = document.querySelector('#admin_filters');
const statusSelect = document.querySelector('#admin_status');
const subjectSelect = document.querySelector('#admin_subject');
const searchInput = document.querySelector('#admin_q');
const exportLink = document.querySelector('#admin_export');
const signOutButton = document.querySelector('#admin_signout');
const statsBox = document.querySelector('#admin_stats');
const messageBox = document.querySelector('#admin_message');
const list = document.querySelector('#admin_list');
const moreButton = document.querySelector('#admin_more');

const STATUSES = ['new', 'triaged', 'in_progress', 'resolved', 'archived', 'spam'];
const state = { cursor: null, loading: false };

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function setMessage(text) {
    if (!text) {
        messageBox.hidden = true;
        messageBox.textContent = '';
        return;
    }
    messageBox.textContent = text;
    messageBox.hidden = false;
}

function showLogin(message) {
    appSection.hidden = true;
    loginSection.hidden = false;
    loginError.hidden = message === undefined;
    loginError.textContent = message ?? '';
}

function showApp() {
    loginSection.hidden = true;
    appSection.hidden = false;
}

async function api(path, options = {}) {
    const response = await fetch(path, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        ...options,
    });
    if (response.status === 401) {
        showLogin('Your session has expired. Please sign in again.');
        throw new Error('unauthorized');
    }
    return response;
}

function queryString() {
    const params = new URLSearchParams();
    if (statusSelect.value) params.set('status', statusSelect.value);
    if (subjectSelect.value) params.set('subject', subjectSelect.value);
    if (searchInput.value.trim()) params.set('q', searchInput.value.trim());
    if (state.cursor) params.set('cursor', state.cursor);
    return params.toString();
}

function syncExportLink() {
    const params = new URLSearchParams();
    if (statusSelect.value) params.set('status', statusSelect.value);
    if (subjectSelect.value) params.set('subject', subjectSelect.value);
    const suffix = params.toString();
    exportLink.href = `/api/admin/contact.csv${suffix ? `?${suffix}` : ''}`;
}

function renderItem(item) {
    const wrapper = element('li', 'admin_item');
    wrapper.dataset.status = item.status;

    const head = element('div', 'admin_item_head');
    head.append(element('span', 'admin_item_ref', item.reference));
    const badge = element('span', 'admin_badge', item.status.replace('_', ' '));
    badge.dataset.status = item.status;
    head.append(badge);
    head.append(
        element('span', 'admin_item_meta', new Date(item.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Dubai' })),
    );
    wrapper.append(head);

    wrapper.append(element('p', 'admin_item_subject', item.subject.label));

    const contact = element('div', 'admin_item_contact');
    contact.append(element('span', null, item.name));
    const mail = document.createElement('a');
    mail.href = `mailto:${item.email}`;
    mail.textContent = item.email;
    contact.append(mail);
    if (item.phone) contact.append(element('span', null, `+${item.phone}`));
    contact.append(element('span', 'admin_item_meta', `source: ${item.source}`));
    wrapper.append(contact);

    wrapper.append(element('p', 'admin_item_message', item.message));

    const answers = Object.entries(item.answers ?? {});
    if (answers.length > 0) {
        const dl = element('dl', 'admin_answers');
        for (const [key, value] of answers) {
            const row = document.createElement('div');
            row.append(element('dt', null, key.replace(/_/g, ' ')));
            row.append(element('dd', null, String(value)));
            dl.append(row);
        }
        wrapper.append(dl);
    }

    if (item.spamScore > 0) {
        wrapper.append(
            element('p', 'admin_item_meta', `spam score ${item.spamScore}: ${(item.spamReasons ?? []).join(', ')}`),
        );
    }

    const actions = element('div', 'admin_actions');
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Status for ${item.reference}`);
    for (const status of STATUSES) {
        const option = document.createElement('option');
        option.value = status;
        option.textContent = status.replace('_', ' ');
        option.selected = status === item.status;
        select.append(option);
    }
    const note = document.createElement('input');
    note.type = 'text';
    note.placeholder = 'Note (optional)';
    note.maxLength = 2000;
    note.setAttribute('aria-label', `Note for ${item.reference}`);
    const save = element('button', 'admin_button', 'Save');
    save.type = 'button';
    save.addEventListener('click', async () => {
        save.disabled = true;
        try {
            const response = await api(`/api/admin/contact/${item.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ status: select.value, note: note.value.trim() || undefined }),
            });
            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                setMessage(body.error?.message ?? 'Could not update this record.');
                return;
            }
            wrapper.dataset.status = select.value;
            badge.dataset.status = select.value;
            badge.textContent = select.value.replace('_', ' ');
            setMessage(`Updated ${item.reference}.`);
            await loadStats();
        } catch {
            /* handled by api() */
        } finally {
            save.disabled = false;
        }
    });
    actions.append(select, note, save);
    wrapper.append(actions);

    return wrapper;
}

async function loadStats() {
    const response = await api('/api/admin/stats');
    if (!response.ok) return;
    const body = await response.json();
    statsBox.replaceChildren();
    const add = (label, value) => {
        const box = element('div', 'admin_stat');
        box.append(element('strong', null, String(value)));
        box.append(document.createTextNode(label));
        statsBox.append(box);
    };
    add('last 7 days', body.volume.last7);
    add('last 30 days', body.volume.last30);
    add('last 90 days', body.volume.last90);
    for (const status of STATUSES) {
        add(status.replace('_', ' '), body.byStatus[status] ?? 0);
    }
}

async function loadPage(reset) {
    if (state.loading) return;
    state.loading = true;
    moreButton.disabled = true;
    try {
        if (reset) {
            state.cursor = null;
            list.replaceChildren();
            setMessage('');
        }
        const response = await api(`/api/admin/contact?${queryString()}`);
        if (!response.ok) {
            setMessage('Could not load the inbox.');
            return;
        }
        const body = await response.json();
        for (const item of body.items) list.append(renderItem(item));
        state.cursor = body.nextCursor;
        moreButton.hidden = state.cursor === null;
        if (reset && body.items.length === 0) setMessage('No messages match this filter.');
    } catch {
        /* handled by api() */
    } finally {
        state.loading = false;
        moreButton.disabled = false;
    }
}

async function loadSubjects() {
    const response = await fetch('/api/contact/subjects', { headers: { Accept: 'application/json' } });
    if (!response.ok) return;
    const body = await response.json();
    for (const subject of body.subjects ?? []) {
        const option = document.createElement('option');
        option.value = subject.slug;
        option.textContent = subject.label;
        subjectSelect.append(option);
    }
}

loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.hidden = true;
    const payload = {
        email: document.querySelector('#admin_email').value.trim(),
        password: document.querySelector('#admin_password').value,
        totp: document.querySelector('#admin_totp').value.trim() || undefined,
    };
    try {
        const response = await fetch('/api/admin/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
            loginError.textContent =
                body.error?.fields?.totp ?? body.error?.message ?? 'Could not sign in.';
            loginError.hidden = false;
            return;
        }
        showApp();
        await Promise.all([loadStats(), loadPage(true)]);
    } catch {
        loginError.textContent = 'Could not reach the server.';
        loginError.hidden = false;
    }
});

filtersForm.addEventListener('submit', (event) => {
    event.preventDefault();
    syncExportLink();
    void loadPage(true);
});

moreButton.addEventListener('click', () => {
    void loadPage(false);
});

signOutButton.addEventListener('click', async () => {
    await fetch('/api/admin/session', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
    showLogin();
});

async function init() {
    await loadSubjects();
    syncExportLink();
    try {
        const response = await fetch('/api/admin/stats', {
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
        });
        if (response.status === 401) {
            showLogin();
            return;
        }
        showApp();
        await Promise.all([loadStats(), loadPage(true)]);
    } catch {
        showLogin('Could not reach the server.');
    }
}

init();
