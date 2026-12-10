import {
    validateEmail,
    validateMessage,
    validateName,
} from './popns_contact_validation.js';

const form = document.querySelector('#contact_form');
const subjectSelect = document.querySelector('#contact_subject');
const fieldsHost = document.querySelector('#contact_fields');
const tokenInput = document.querySelector('#contact_token');
const sourceInput = document.querySelector('#contact_source');
const submitButton = document.querySelector('#contact_submit');
const summary = document.querySelector('#contact_error_summary');
const summaryList = document.querySelector('#contact_error_list');
const successBox = document.querySelector('#contact_success');

const state = {
    subjects: [],
    countries: [],
    current: null,
    values: new Map(),
    phone: { country: 'AE', prefix: '', number: '' },
    submitting: false,
};

const CORE_KEYS = new Set(['name', 'email', 'phone', 'message']);

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function fieldId(key) {
    return `contact_field_${key}`;
}

function errorId(key) {
    return `contact_error_${key}`;
}

function showFormError(message) {
    clearErrors();
    const item = document.createElement('li');
    item.textContent = message;
    summaryList.append(item);
    summary.hidden = false;
    summary.focus();
}

function clearErrors() {
    summary.hidden = true;
    summaryList.replaceChildren();
    fieldsHost.querySelectorAll('[aria-invalid="true"]').forEach((node) => {
        node.removeAttribute('aria-invalid');
    });
    fieldsHost.querySelectorAll('.contact_error').forEach((node) => node.remove());
}

function showErrors(errors) {
    clearErrors();
    const entries = Object.entries(errors);
    if (entries.length === 0) return;

    for (const [key, message] of entries) {
        const anchor = document.createElement('a');
        anchor.href = `#${fieldId(key)}`;
        anchor.textContent = message;
        anchor.addEventListener('click', (event) => {
            event.preventDefault();
            const target = document.getElementById(fieldId(key));
            target?.focus();
        });
        const item = document.createElement('li');
        item.append(anchor);
        summaryList.append(item);

        const control = document.getElementById(fieldId(key));
        if (control) {
            control.setAttribute('aria-invalid', 'true');
            const note = element('p', 'contact_error', message);
            note.id = errorId(key);
            control.insertAdjacentElement('afterend', note);
        }
    }

    summary.hidden = false;
    summary.focus();
}

function rememberValues() {
    for (const field of state.current?.fields ?? []) {
        if (field.key === 'phone') continue;
        const control = document.getElementById(fieldId(field.key));
        if (control && 'value' in control) {
            state.values.set(field.key, control.value);
        }
    }
    const numberInput = document.getElementById(fieldId('phone'));
    if (numberInput) state.phone.number = numberInput.value;
    const prefixSelect = document.getElementById('contact_phone_prefix');
    if (prefixSelect) state.phone.prefix = prefixSelect.value;
    const countrySelect = document.getElementById('contact_phone_country');
    if (countrySelect) state.phone.country = countrySelect.value;
}

function describe(field, control) {
    const ids = [];
    if (field.helpText) ids.push(`${fieldId(field.key)}_help`);
    control.setAttribute('aria-describedby', ids.join(' '));
}

function buildLabel(field, targetId) {
    const label = element('label', null, field.label);
    label.htmlFor = targetId;
    return label;
}

function buildTextControl(field) {
    const id = fieldId(field.key);
    const input = document.createElement('input');
    input.id = id;
    input.name = field.key;
    input.type = field.type === 'email' ? 'email' : 'text';
    input.value = state.values.get(field.key) ?? '';
    if (field.autocomplete) input.autocomplete = field.autocomplete;
    if (field.type === 'email') input.inputMode = 'email';
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.maxLength) input.maxLength = field.maxLength;
    if (field.minLength) input.minLength = field.minLength;
    if (field.required) input.required = true;
    return input;
}

function buildTextarea(field) {
    const id = fieldId(field.key);
    const textarea = document.createElement('textarea');
    textarea.id = id;
    textarea.name = field.key;
    textarea.rows = 6;
    textarea.value = state.values.get(field.key) ?? '';
    if (field.placeholder) textarea.placeholder = field.placeholder;
    if (field.maxLength) textarea.maxLength = field.maxLength;
    if (field.minLength) textarea.minLength = field.minLength;
    if (field.required) textarea.required = true;
    return textarea;
}

function buildSelect(field) {
    const id = fieldId(field.key);
    const select = document.createElement('select');
    select.id = id;
    select.name = field.key;
    if (field.required) select.required = true;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = field.required;
    placeholder.selected = true;
    placeholder.textContent = field.placeholder ?? 'Choose an option';
    select.append(placeholder);
    for (const option of field.options ?? []) {
        const node = document.createElement('option');
        node.value = option.value;
        node.textContent = option.label;
        select.append(node);
    }
    select.value = state.values.get(field.key) ?? '';
    return select;
}

function buildChoiceGroup(field, type) {
    const group = document.createElement('fieldset');
    group.className = 'contact_choice_group';
    group.id = fieldId(field.key);
    const legend = element('legend', null, field.label);
    group.append(legend);
    const options =
        type === 'rating'
            ? ['1', '2', '3', '4', '5'].map((value) => ({ value, label: value }))
            : (field.options ?? []);
    for (const option of options) {
        const wrapper = element('label', 'contact_choice');
        const input = document.createElement('input');
        input.type = type === 'rating' ? 'radio' : 'checkbox';
        input.name = field.key;
        input.value = option.value;
        if (type === 'rating') input.required = field.required;
        if (state.values.get(field.key) === option.value) input.checked = true;
        wrapper.append(input, document.createTextNode(option.label));
        group.append(wrapper);
    }
    return group;
}

function buildPhoneField(field) {
    const group = element('fieldset', 'contact_phone_group');
    group.id = `${fieldId(field.key)}_group`;
    const legend = element('legend', null, field.required ? field.label : `${field.label} (optional)`);
    group.append(legend);

    const countryPart = element('div', 'contact_phone_part');
    const countryLabel = element('label', null, 'Country');
    countryLabel.htmlFor = 'contact_phone_country';
    const countrySelect = document.createElement('select');
    countrySelect.id = 'contact_phone_country';
    countrySelect.name = 'phoneCountry';
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = 'Choose a country';
    countrySelect.append(blank);
    for (const country of state.countries) {
        const option = document.createElement('option');
        option.value = country.iso2;
        option.textContent = `${country.flag} ${country.shortName ?? country.name} (+${country.dialCode})`;
        countrySelect.append(option);
    }
    countrySelect.value = state.phone.country;
    countryPart.append(countryLabel, countrySelect);

    const prefixPart = element('div', 'contact_phone_part');
    prefixPart.id = 'contact_phone_prefix_part';
    const prefixLabel = element('label', null, 'Prefix');
    prefixLabel.htmlFor = 'contact_phone_prefix';
    const prefixSelect = document.createElement('select');
    prefixSelect.id = 'contact_phone_prefix';
    prefixSelect.name = 'phonePrefix';
    prefixPart.append(prefixLabel, prefixSelect);

    const numberPart = element('div', 'contact_phone_part contact_phone_number');
    const numberLabel = element('label', null, 'Number');
    numberLabel.htmlFor = fieldId(field.key);
    const numberInput = document.createElement('input');
    numberInput.id = fieldId(field.key);
    numberInput.name = field.key;
    numberInput.type = 'tel';
    numberInput.inputMode = 'numeric';
    numberInput.autocomplete = 'tel';
    numberInput.value = state.phone.number;
    numberPart.append(numberLabel, numberInput);

    group.append(countryPart, prefixPart, numberPart);

    const syncPrefix = () => {
        const selected = state.countries.find((country) => country.iso2 === countrySelect.value);
        const prefixes = selected?.mobilePrefixes ?? [];
        prefixSelect.replaceChildren();
        if (prefixes.length === 0) {
            prefixPart.hidden = true;
            prefixSelect.disabled = true;
            prefixSelect.required = false;
            numberInput.maxLength = 15;
            return;
        }
        prefixPart.hidden = false;
        prefixSelect.disabled = false;
        prefixSelect.required = true;
        numberInput.maxLength = 7;
        for (const prefix of prefixes) {
            const option = document.createElement('option');
            option.value = prefix;
            option.textContent = prefix;
            prefixSelect.append(option);
        }
        prefixSelect.value = prefixes.includes(state.phone.prefix) ? state.phone.prefix : prefixes[0];
    };

    countrySelect.addEventListener('change', () => {
        state.phone.country = countrySelect.value;
        state.phone.prefix = '';
        syncPrefix();
    });
    prefixSelect.addEventListener('change', () => {
        state.phone.prefix = prefixSelect.value;
    });
    numberInput.addEventListener('input', () => {
        numberInput.value = numberInput.value.replace(/[^0-9]/g, '');
    });

    syncPrefix();
    return group;
}

function renderField(field) {
    const wrapper = element('div', 'contact_field');
    let control;

    if (field.key === 'phone' && field.type === 'tel') {
        control = buildPhoneField(field);
        wrapper.append(control);
        return wrapper;
    }

    switch (field.type) {
        case 'textarea':
            control = buildTextarea(field);
            break;
        case 'select':
            control = buildSelect(field);
            break;
        case 'rating':
        case 'checkbox':
            control = buildChoiceGroup(field, field.type);
            break;
        case 'date': {
            control = document.createElement('input');
            control.id = fieldId(field.key);
            control.name = field.key;
            control.type = 'date';
            control.value = state.values.get(field.key) ?? '';
            if (field.required) control.required = true;
            break;
        }
        default:
            control = buildTextControl(field);
    }

    if (field.type === 'rating' || field.type === 'checkbox') {
        wrapper.append(control);
    } else {
        wrapper.append(buildLabel(field, fieldId(field.key)), control);
    }

    if (field.helpText) {
        const help = element('p', 'contact_help', field.helpText);
        help.id = `${fieldId(field.key)}_help`;
        wrapper.append(help);
    }
    if (field.type !== 'rating' && field.type !== 'checkbox') {
        describe(field, control);
    }
    return wrapper;
}

function renderFields() {
    fieldsHost.replaceChildren();
    for (const field of state.current?.fields ?? []) {
        fieldsHost.append(renderField(field));
    }
}

function selectSubject(slug) {
    const subject = state.subjects.find((entry) => entry.slug === slug);
    if (!subject) return;
    rememberValues();
    state.current = subject;
    renderFields();
}

function validateField(field) {
    if (field.key === 'phone') {
        const numberInput = document.getElementById(fieldId('phone'));
        const digits = numberInput?.value.trim() ?? '';
        if (digits.length === 0) {
            return field.required ? 'Please fill in this field.' : null;
        }
        const country = document.getElementById('contact_phone_country')?.value ?? '';
        if (country.length === 0) return 'Please choose a country for your phone number.';
        const prefixPart = document.getElementById('contact_phone_prefix_part');
        const prefix = document.getElementById('contact_phone_prefix')?.value ?? '';
        if (prefixPart && !prefixPart.hidden && prefix.length === 0) {
            return 'Please choose your mobile prefix.';
        }
        if (country === 'AE' && digits.length !== 7) {
            return 'A UAE mobile number has 7 digits after the prefix.';
        }
        return null;
    }

    const control = document.getElementById(fieldId(field.key));
    if (!control) return null;

    if (field.type === 'rating' || field.type === 'checkbox') {
        const checked = control.querySelector('input:checked');
        if (field.required && checked === null) return 'Please fill in this field.';
        return null;
    }

    const value = control.value.trim();
    if (value.length === 0) {
        return field.required ? 'Please fill in this field.' : null;
    }

    if (field.type === 'email') {
        const result = validateEmail(value);
        return result.ok ? null : result.message;
    }
    if (field.key === 'name') {
        const result = validateName(value);
        return result.ok ? null : result.message;
    }
    if (field.type === 'textarea') {
        const result = validateMessage(value, field.minLength ?? 10, field.maxLength ?? 4000);
        return result.ok ? null : result.message;
    }
    if (field.type === 'select') {
        const allowed = (field.options ?? []).some((option) => option.value === value);
        return allowed ? null : 'Please choose one of the listed options.';
    }
    if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return 'Please enter a valid date.';
    }
    return null;
}

function collectPayload() {
    const payload = {
        subject: subjectSelect.value,
        answers: {},
        source: sourceInput.value || 'web',
        formToken: tokenInput.value,
        website: document.querySelector('#contact_website')?.value ?? '',
    };

    for (const field of state.current?.fields ?? []) {
        if (field.key === 'phone') {
            const numberInput = document.getElementById(fieldId('phone'));
            const digits = numberInput?.value.trim() ?? '';
            const country = document.getElementById('contact_phone_country')?.value ?? '';
            const prefixPart = document.getElementById('contact_phone_prefix_part');
            const prefix = document.getElementById('contact_phone_prefix')?.value ?? '';
            if (digits.length === 0) {
                payload.phone = null;
                payload.phoneCountry = null;
            } else if (prefixPart && !prefixPart.hidden && prefix.length > 0) {
                payload.phone = `${prefix}${digits}`;
                payload.phoneCountry = country;
            } else {
                payload.phone = digits;
                payload.phoneCountry = country;
            }
            continue;
        }

        const control = document.getElementById(fieldId(field.key));
        if (!control) continue;

        if (field.type === 'rating' || field.type === 'checkbox') {
            const checked = control.querySelector('input:checked');
            if (field.type === 'rating') {
                if (checked) payload.answers[field.key] = checked.value;
            } else {
                payload.answers[field.key] = checked !== null;
            }
            continue;
        }

        const value = control.value.trim();
        if (CORE_KEYS.has(field.key)) {
            payload[field.key] = value;
        } else if (value.length > 0) {
            payload.answers[field.key] = value;
        }
    }

    return payload;
}

async function fetchToken() {
    const source = sourceInput.value || 'web';
    const response = await fetch(`/api/contact/token?source=${encodeURIComponent(source)}`, {
        headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('token');
    const body = await response.json();
    tokenInput.value = body.formToken;
}

function setBusy(busy) {
    state.submitting = busy;
    form.setAttribute('aria-busy', String(busy));
    submitButton.disabled = busy;
}

async function submit(event) {
    event.preventDefault();
    if (state.submitting) return;

    clearErrors();

    if (subjectSelect.value.length === 0) {
        showErrors({ subject: 'Please choose a subject from the list.' });
        subjectSelect.setAttribute('aria-invalid', 'true');
        return;
    }

    const errors = {};
    for (const field of state.current?.fields ?? []) {
        const problem = validateField(field);
        if (problem !== null) errors[field.key] = problem;
    }
    if (Object.keys(errors).length > 0) {
        showErrors(errors);
        return;
    }

    setBusy(true);
    try {
        if (tokenInput.value.length === 0) await fetchToken();
        const response = await fetch(form.action, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(collectPayload()),
        });
        const body = await response.json().catch(() => ({}));

        if (response.ok) {
            console.info('✅✅✅✅✅✅ - [CONTACT-FORM] message accepted status=' + response.status);
            form.hidden = true;
            summary.hidden = true;
            successBox.hidden = false;
            successBox.focus?.();
            return;
        }

        if (response.status === 422 && body.error?.fields) {
            showErrors(body.error.fields);
            return;
        }
        if (response.status === 429) {
            showFormError('Too many messages from this connection. Please try again a little later.');
            return;
        }
        if (response.status === 422 && body.error?.code === 'FORM_TOKEN_INVALID') {
            tokenInput.value = '';
            showFormError('This form expired. Please send again.');
            return;
        }
        showFormError(body.error?.message ?? 'We could not send your message. Please try again.');
    } catch (error) {
        console.error('❗❗❗❗❗❗ - [CONTACT-FORM] submit failed before a usable response', error);
        showFormError('We could not reach the server. Please check your connection and try again.');
    } finally {
        setBusy(false);
    }
}

async function init() {
    try {
        const [subjectsResponse, countriesResponse] = await Promise.all([
            fetch('/api/contact/subjects', { headers: { Accept: 'application/json' } }),
            fetch('/api/contact/countries', { headers: { Accept: 'application/json' } }),
        ]);
        if (!subjectsResponse.ok || !countriesResponse.ok) throw new Error('catalog');

        const subjectsBody = await subjectsResponse.json();
        const countriesBody = await countriesResponse.json();
        state.subjects = subjectsBody.subjects ?? [];
        state.countries = countriesBody.countries ?? [];

        subjectSelect.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.disabled = true;
        placeholder.selected = true;
        placeholder.textContent = 'Choose a subject';
        subjectSelect.append(placeholder);
        for (const subject of state.subjects) {
            const option = document.createElement('option');
            option.value = subject.slug;
            option.textContent = subject.label;
            subjectSelect.append(option);
        }

        const params = new URLSearchParams(window.location.search);
        const source = params.get('source');
        if (source && /^[a-z0-9_-]{1,32}$/.test(source)) sourceInput.value = source;

        await fetchToken();
    } catch {
        showFormError('The form could not load. Please refresh the page.');
        submitButton.disabled = true;
    }
}

subjectSelect.addEventListener('change', () => {
    subjectSelect.removeAttribute('aria-invalid');
    selectSubject(subjectSelect.value);
});
form.addEventListener('submit', submit);

init();
